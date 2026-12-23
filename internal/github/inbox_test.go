//go:build darwin || linux

package github

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
)

// inboxEnv is an inbox fetching through a fake gh, on a clock of its own, with a ledger in tickets.
type inboxEnv struct {
	t       *testing.T
	ib      *InboxOps
	mux     *http.ServeMux
	clock   *testkit.InboxClock
	fake    *testkit.InboxFake
	tickets string
	orgs    []string
}

func inboxSetup(t *testing.T) *inboxEnv {
	t.Helper()
	tickets := t.TempDir()
	e := &inboxEnv{t: t, ib: InboxNewOps(server.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TicketsDir: tickets})), mux: http.NewServeMux(),
		clock: &testkit.InboxClock{T: testkit.InboxNow}, fake: &testkit.InboxFake{Answers: map[string]testkit.InboxAnswer{}}, tickets: tickets}
	e.ib.Now, e.ib.Loc, e.ib.Run = e.clock.Now, testkit.InboxZone, e.fake.Run
	e.mux.HandleFunc("GET /api/inbox", e.ib.handleGet)
	t.Cleanup(func() { InboxWait(e.ib) })
	return e
}

// answer has the fake answer the call a fetch makes now.
func (e *inboxEnv) answer(a testkit.InboxAnswer) {
	lookback := e.clock.Now().In(testkit.InboxZone).AddDate(0, 0, -inboxLookback).Format(InboxTimeShape)
	e.fake.Mu.Lock()
	defer e.fake.Mu.Unlock()
	e.fake.Answers[strings.Join(inboxArgs(inboxSearches(e.orgs, lookback)), "\x00")] = a
}

func (e *inboxEnv) get(query string) InboxPayload {
	e.t.Helper()
	rec := testkit.Call(e.t, e.mux, "GET", "/api/inbox"+query, nil)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("GET /api/inbox%s: %d %s", query, rec.Code, rec.Body)
	}
	return testkit.Decode[InboxPayload](e.t, rec)
}

func inboxFixture(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "inbox", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func inboxURLs(rows []InboxRow) []string {
	var urls []string
	for _, r := range rows {
		urls = append(urls, strings.TrimPrefix(r.URL, "https://github.com/example/"))
	}
	return urls
}

func inboxRowAt(t *testing.T, rows []InboxRow, path string) InboxRow {
	t.Helper()
	for _, r := range rows {
		if r.URL == "https://github.com/example/"+path {
			return r
		}
	}
	t.Fatalf("no row %s in %v", path, inboxURLs(rows))
	return InboxRow{}
}

func inboxCheckReasons(t *testing.T, row InboxRow, want ...inboxReason) {
	t.Helper()
	if !reflect.DeepEqual(row.Reasons, textx.OrEmpty(want)) {
		t.Errorf("%s reasons:\n got %+v\nwant %+v", row.URL, row.Reasons, want)
	}
}

// A response shaped as a live one, its repos, numbers, keys and commits made up: your PR held up by a
// reviewer's thread and a conflict (a bot's comment never counts), three PRs whose author answered
// your threads, four with new commits since your review, and eight days of activity.
func TestInboxSortsTheLiveResponse(t *testing.T) {
	e := inboxSetup(t)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "response.json")})
	p := e.get("")
	if p.Login != "me" || len(p.Orgs) != 0 || p.FetchedAt != "2026-10-19T03:25:00Z" || p.Refreshing || p.Error != "" ||
		p.Lookback != "2026-10-10T23:25:00-04:00" {
		t.Errorf("header: login %q orgs %v fetched %q refreshing %v error %q lookback %q", p.Login, p.Orgs, p.FetchedAt, p.Refreshing, p.Error, p.Lookback)
	}
	if want := (InboxRate{Cost: 9, Remaining: 4957, ResetAt: "2026-10-19T04:01:43Z"}); p.Rate != want {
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
		if i > 0 && timex.ParseRFC3339(ev.At).After(timex.ParseRFC3339(p.Activity[i-1].At)) {
			t.Errorf("activity out of order at %d: %s after %s", i, ev.At, p.Activity[i-1].At)
		}
	}
	if len(p.Activity) != 32 || kinds[InboxReviewed] != 22 || kinds[InboxMerged] != 7 || kinds[InboxOpened] != 3 || kinds[inboxClosed] != 0 {
		t.Errorf("activity: %d events, %v", len(p.Activity), kinds)
	}
	if first, last := p.Activity[0], p.Activity[len(p.Activity)-1]; first.URL != "https://github.com/example/docs/pull/2" || first.State != "APPROVED" ||
		last.URL != "https://github.com/example/infra/pull/9" || last.Kind != InboxMerged || last.At != "2026-10-13T12:07:11Z" {
		t.Errorf("first %+v, last %+v", first, last)
	}
	if want := (InboxCounts{Requested: 0, Mine: 1, Reviewing: 7, Recent: 70}); p.Total != want || p.More != (inboxMore{}) {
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
		testkit.WriteFile(t, filepath.Join(dir, key+".json"), `{"key": "`+key+`", "status": "implementing", "repos": `+repos+`}`)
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
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "synthetic.json")})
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
		n, err := httpx.DecodeLoose[inboxNode]([]byte(`{"url": "https://github.com/example/app/pull/7", "number": 7, "state": "OPEN", "headRefOid": "abc",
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

// A PR of yours with nothing for you to do waits on what holds it: an approved one whose checks still
// run waits on its CI, not on a review, and is not your turn; one still to be approved waits on its
// reviewers whatever its checks do.
func TestInboxRowWaitsOnWhatHoldsIt(t *testing.T) {
	approval := `{"state": "APPROVED", "submittedAt": "2026-10-18T10:00:00Z", "author": {"login": "ada"}, "commit": {"oid": "abc"}}`
	for _, tc := range []struct {
		name, decision, reviews, rollup, merge, draft string
		want                                          []inboxReason
		turn                                          string
	}{
		{"approved, CI running", "APPROVED", approval, `{"state": "PENDING"}`, "BLOCKED", "false",
			[]inboxReason{{Code: "checks-running"}}, "them"},
		{"approved, CI expected", "APPROVED", approval, `{"state": "EXPECTED"}`, "BLOCKED", "false",
			[]inboxReason{{Code: "checks-running"}}, "them"},
		{"no review required, approved, CI running", "", approval, `{"state": "PENDING"}`, "BLOCKED", "false",
			[]inboxReason{{Code: "checks-running"}}, "them"},
		{"approved draft, CI running", "APPROVED", approval, `{"state": "PENDING"}`, "BLOCKED", "true",
			[]inboxReason{{Code: "checks-running"}, {Code: "draft"}}, "fyi"},
		{"a review required, CI running", "REVIEW_REQUIRED", "", `{"state": "PENDING"}`, "BLOCKED", "false",
			[]inboxReason{{Code: "waiting-review"}}, "them"},
		{"approved, CI green", "APPROVED", approval, `{"state": "SUCCESS"}`, "CLEAN", "false",
			[]inboxReason{{Code: "ready-to-merge", At: "2026-10-18T10:00:00Z"}}, "you"},
		{"approved, no CI", "APPROVED", approval, "null", "CLEAN", "false",
			[]inboxReason{{Code: "ready-to-merge", At: "2026-10-18T10:00:00Z"}}, "you"},
		{"approved, CI green, still blocked", "APPROVED", approval, `{"state": "SUCCESS"}`, "BLOCKED", "false",
			[]inboxReason{{Code: "waiting-review"}}, "them"},
	} {
		n, err := httpx.DecodeLoose[inboxNode]([]byte(`{"url": "https://github.com/example/app/pull/7", "number": 7, "state": "OPEN", "headRefOid": "abc",
			"isDraft": ` + tc.draft + `, "reviewDecision": "` + tc.decision + `", "mergeStateStatus": "` + tc.merge + `",
			"commits": {"nodes": [{"commit": {"statusCheckRollup": ` + tc.rollup + `}}]}, "latestReviews": {"nodes": [` + tc.reviews + `]}}`))
		if err != nil {
			t.Fatal(err)
		}
		row := inboxMineRow(&n, "me")
		if !reflect.DeepEqual(row.Reasons, tc.want) || row.Turn != tc.turn {
			t.Errorf("%s: reasons %+v turn %q, want %+v turn %q", tc.name, row.Reasons, row.Turn, tc.want, tc.turn)
		}
	}
}

// The gh call is one read-only query whose searches GitHub can answer: no OR or brackets, sorted by
// update, the orgs and the lookback only ever as typed field values.
func TestInboxCallIsOneReadOnlyQuery(t *testing.T) {
	if strings.Contains(strings.ToLower(InboxQuery), "mutation") {
		t.Error("the query holds a mutation")
	}
	s := inboxSearches([]string{"example", "acme"}, "2026-10-10T23:25:00-04:00")
	want := []string{"gh", "api", "graphql", "-f", "query=" + InboxQuery,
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
	if strings.Contains(InboxQuery, "org:") || strings.Contains(InboxQuery, "updated:") {
		t.Error("the query holds a search value")
	}
	if none := inboxSearches(nil, "x"); strings.Contains(none.mine, "org:") {
		t.Errorf("a ledger without PRs searches every org: %q", none.mine)
	}
}

func TestInboxKeepsAResultForItsTTL(t *testing.T) {
	e := inboxSetup(t)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "response.json")})
	if p := e.get(""); len(p.Mine) != 1 || e.fake.Count() != 1 {
		t.Fatalf("first GET: %d mine, %d calls", len(p.Mine), e.fake.Count())
	}
	e.clock.Advance(InboxTTL - time.Second)
	if p := e.get(""); p.Refreshing || len(p.Mine) != 1 || e.fake.Count() != 1 {
		t.Errorf("within the TTL: refreshing %v, %d calls", p.Refreshing, e.fake.Count())
	}
}

// A stale result is answered at once while one fetch runs in the background, however many requests
// come meanwhile.
func TestInboxRefetchesAStaleResultInTheBackground(t *testing.T) {
	e := inboxSetup(t)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "response.json")})
	e.get("")
	e.clock.Advance(InboxTTL)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "synthetic.json")})
	e.fake.Gate, e.fake.Called = make(chan struct{}), make(chan struct{}, 1)
	p := e.get("")
	if !p.Refreshing || len(p.Mine) != 1 || p.FetchedAt != "2026-10-19T03:25:00Z" {
		t.Errorf("a stale GET: refreshing %v, %d mine, fetched %s", p.Refreshing, len(p.Mine), p.FetchedAt)
	}
	<-e.fake.Called
	if p := e.get(""); !p.Refreshing {
		t.Error("a GET while the fetch runs is not refreshing")
	}
	close(e.fake.Gate)
	InboxWait(e.ib)
	p = e.get("")
	if p.Refreshing || len(p.Mine) != 5 || p.FetchedAt != "2026-10-19T03:30:00Z" || e.fake.Count() != 2 {
		t.Errorf("after the fetch: refreshing %v, %d mine, fetched %s, %d calls", p.Refreshing, len(p.Mine), p.FetchedAt, e.fake.Count())
	}
}

// Requests with nothing kept wait for the one fetch they share.
func TestInboxSharesOneFetch(t *testing.T) {
	e := inboxSetup(t)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "response.json")})
	e.fake.Gate, e.fake.Called = make(chan struct{}), make(chan struct{}, 3)
	results := make(chan InboxPayload, 3)
	for range 3 {
		go func() {
			rec := httptest.NewRecorder()
			e.mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/inbox", nil))
			var p InboxPayload
			_ = json.Unmarshal(rec.Body.Bytes(), &p)
			results <- p
		}()
	}
	<-e.fake.Called
	close(e.fake.Gate)
	for range 3 {
		if p := <-results; len(p.Mine) != 1 {
			t.Errorf("a request answered %d mine", len(p.Mine))
		}
	}
	if n := e.fake.Count(); n != 1 {
		t.Errorf("%d gh calls, want 1", n)
	}
}

// ?fresh=1 fetches again at most once per inboxFreshGap, and joins a fetch running.
func TestInboxFreshFetchesAtMostEveryGap(t *testing.T) {
	e := inboxSetup(t)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "response.json")})
	e.get("")
	e.clock.Advance(10 * time.Second)
	if p := e.get("?fresh=1"); e.fake.Count() != 1 || p.Refreshing {
		t.Errorf("fresh 10s after a fetch: %d calls, refreshing %v", e.fake.Count(), p.Refreshing)
	}
	e.clock.Advance(11 * time.Second)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "synthetic.json")})
	if p := e.get("?fresh=1"); e.fake.Count() != 2 || len(p.Mine) != 5 || p.FetchedAt != "2026-10-19T03:25:21Z" {
		t.Errorf("fresh 21s after: %d calls, %d mine, fetched %s", e.fake.Count(), len(p.Mine), p.FetchedAt)
	}
	e.clock.Advance(time.Minute)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "response.json")})
	e.fake.Gate, e.fake.Called = make(chan struct{}), make(chan struct{}, 1)
	done := make(chan InboxPayload)
	go func() { done <- e.get("?fresh=1") }()
	<-e.fake.Called
	go func() { done <- e.get("?fresh=1") }()
	close(e.fake.Gate)
	for range 2 {
		if p := <-done; len(p.Mine) != 1 {
			t.Errorf("a fresh request joining the fetch got %d mine", len(p.Mine))
		}
	}
	if n := e.fake.Count(); n != 3 {
		t.Errorf("%d calls, want 3", n)
	}
}

// A failure keeps the last good rows beside its error, and is tried again after InboxErrTTL.
func TestInboxKeepsTheRowsOfAFailedFetch(t *testing.T) {
	e := inboxSetup(t)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "response.json")})
	e.get("")
	e.clock.Advance(InboxTTL)
	e.answer(testkit.InboxAnswer{Stderr: "To get started with GitHub CLI, please run:  gh auth login", Err: errors.New("exit status 4")})
	e.get("")
	InboxWait(e.ib)
	p := e.get("")
	if p.Error != "gh is not logged in to github.com, or its token expired: run gh auth login" || len(p.Mine) != 1 || p.FetchedAt != "2026-10-19T03:25:00Z" {
		t.Errorf("after a failure: error %q, %d mine, fetched %s", p.Error, len(p.Mine), p.FetchedAt)
	}
	e.clock.Advance(InboxErrTTL - time.Second)
	e.get("")
	if n := e.fake.Count(); n != 2 {
		t.Errorf("tried again too soon: %d calls", n)
	}
	e.clock.Advance(time.Second)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "synthetic.json")})
	e.get("")
	InboxWait(e.ib)
	if p := e.get(""); p.Error != "" || len(p.Mine) != 5 || e.fake.Count() != 3 {
		t.Errorf("after the retry: error %q, %d mine, %d calls", p.Error, len(p.Mine), e.fake.Count())
	}
}

// Below inboxRateFloor points left, nothing fetches until GitHub's budget resets.
func TestInboxWaitsForGitHubsBudget(t *testing.T) {
	e := inboxSetup(t)
	low := strings.Replace(inboxFixture(t, "synthetic.json"), `"remaining": 4900`, `"remaining": 120`, 1)
	e.answer(testkit.InboxAnswer{Stdout: low})
	if p := e.get(""); !p.Rate.Low || p.Rate.Remaining != 120 {
		t.Fatalf("rate %+v", p.Rate)
	}
	e.clock.Advance(InboxTTL + time.Minute)
	if p := e.get("?fresh=1"); !p.Rate.Low || p.Refreshing || e.fake.Count() != 1 {
		t.Errorf("with the budget low: rate %+v, refreshing %v, %d calls", p.Rate, p.Refreshing, e.fake.Count())
	}
	e.clock.Advance(time.Hour)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "response.json")})
	if p := e.get("?fresh=1"); p.Rate.Low || len(p.Mine) != 1 || e.fake.Count() != 2 {
		t.Errorf("after the reset: rate %+v, %d mine, %d calls", p.Rate, len(p.Mine), e.fake.Count())
	}
}

// A request with nothing kept waits for the fetch at most inboxFirstWait, then answers the empty
// payload, refreshing.
func TestInboxFirstRequestWaitsAtMostAWhile(t *testing.T) {
	e := inboxSetup(t)
	e.ib.firstWait = 20 * time.Millisecond
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "response.json")})
	e.fake.Gate = make(chan struct{})
	p := e.get("")
	if !p.Refreshing || p.FetchedAt != "" || p.Mine == nil || len(p.Mine) != 0 || p.Activity == nil || p.Orgs == nil {
		t.Errorf("the empty payload: %+v", p)
	}
	close(e.fake.Gate)
}

func TestInboxTimesGHOut(t *testing.T) {
	e := inboxSetup(t)
	e.ib.timeout = 20 * time.Millisecond
	e.fake.Gate = make(chan struct{})
	defer close(e.fake.Gate)
	if p := e.get(""); p.Error != "gh timed out after 20ms" || p.Refreshing {
		t.Errorf("error %q, refreshing %v", p.Error, p.Refreshing)
	}
}

// The result is written to inbox.json after each successful fetch and read on first use.
func TestInboxKeepsItsResultOnDisk(t *testing.T) {
	e := inboxSetup(t)
	cache := filepath.Join(t.TempDir(), "workbench", InboxCacheName)
	e.ib.cachePath = cache
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "response.json")})
	want := e.get("")
	data, err := os.ReadFile(cache)
	if err != nil {
		t.Fatal(err)
	}
	var kept InboxPayload
	if err := json.Unmarshal(data, &kept); err != nil || !reflect.DeepEqual(kept, want) {
		t.Fatalf("inbox.json differs from the answer: %v", err)
	}
	if matches, _ := filepath.Glob(cache + ".*.tmp"); len(matches) > 0 {
		t.Errorf("temporary files left: %v", matches)
	}

	restarted := inboxSetup(t)
	restarted.ib.cachePath = cache
	restarted.clock.Advance(time.Minute)
	if p := restarted.get(""); !reflect.DeepEqual(p, want) || restarted.fake.Count() != 0 {
		t.Errorf("after a restart: %d calls, the answer differs: %v", restarted.fake.Count(), !reflect.DeepEqual(p, want))
	}
	stale := inboxSetup(t)
	stale.ib.cachePath = cache
	stale.clock.Advance(InboxTTL)
	stale.fake.Gate = make(chan struct{})
	if p := stale.get(""); !p.Refreshing || len(p.Mine) != 1 {
		t.Errorf("a stale cache: refreshing %v, %d mine", p.Refreshing, len(p.Mine))
	}
	close(stale.fake.Gate)
}

func TestInboxRouteNeedsTerminals(t *testing.T) {
	for listen, want := range map[string]bool{"127.0.0.1:7878": true, "0.0.0.0:7878": false} {
		s := server.ServerWith(&configpkg.Config{Listen: listen, TmuxSocket: "cbt-inbox-" + textx.RandomHex(4), TicketsDir: t.TempDir()})
		mux := http.NewServeMux()
		s.Routes(mux, http.NotFoundHandler())
		_, pattern := mux.Handler(httptest.NewRequest("GET", "/api/inbox", nil))
		if _, ok := InboxBySrv.Load(s); ok != want || (pattern == "GET /api/inbox") != want {
			t.Errorf("listen %s: inbox %v, pattern %q", listen, ok, pattern)
		}
	}
}

// While GitHub is off the inbox answers the empty payload, fresh or not, and runs no gh; on again,
// it fetches.
func TestInboxWithoutGitHub(t *testing.T) {
	e := inboxSetup(t)
	e.answer(testkit.InboxAnswer{Stdout: inboxFixture(t, "response.json")})
	e.ib.s.Cfg.Tools = &configpkg.ToolsFound{Twg: true}
	for _, query := range []string{"", "?fresh=1"} {
		if p := e.get(query); !reflect.DeepEqual(p, InboxEmpty()) || e.fake.Count() != 0 {
			t.Errorf("GET /api/inbox%s: %+v, %d gh calls", query, p, e.fake.Count())
		}
	}
	e.ib.s.Cfg.Tools.GH = true
	if p := e.get(""); len(p.Mine) != 1 || e.fake.Count() != 1 {
		t.Errorf("with GitHub on again: %d mine, %d gh calls", len(p.Mine), e.fake.Count())
	}
}

// An approved draft with green checks is not ready to merge: its one reason is the draft, and its
// turn is yours (Ready for review), so neither Home nor the Merge tab offers a merge GitHub refuses.
func TestInboxApprovedDraftIsNotReady(t *testing.T) {
	for _, tc := range []struct {
		name  string
		draft bool
		want  []inboxReason
	}{
		{"approved and green", false, []inboxReason{{Code: inboxWhyReady, At: "2026-10-18T10:00:00Z"}}},
		{"approved and green, a draft", true, []inboxReason{{Code: inboxWhyDraft}}},
	} {
		n, err := httpx.DecodeLoose[inboxNode]([]byte(`{"url": "https://github.com/example/app/pull/41", "number": 41, "state": "OPEN", "headRefOid": "abc",
			"isDraft": ` + strconv.FormatBool(tc.draft) + `, "reviewDecision": "APPROVED", "mergeStateStatus": "CLEAN",
			"commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "SUCCESS"}}}]},
			"latestReviews": {"nodes": [{"state": "APPROVED", "submittedAt": "2026-10-18T10:00:00Z", "author": {"login": "ada"}, "commit": {"oid": "abc"}}]}}`))
		if err != nil {
			t.Fatal(err)
		}
		row := inboxMineRow(&n, "me")
		inboxCheckReasons(t, row, tc.want...)
		if row.Turn != inboxTurnYou {
			t.Errorf("%s: turn %q, want yours", tc.name, row.Turn)
		}
	}
}

// The searches of open PRs keep only the PRs that read open: GitHub's search finds a PR a while after
// it merged or closed, and a merged PR of yours kept its "Merge …" ask until the inbox's next read
// (C5). A node that says no state is kept, as before.
func TestInboxDropsShutPRsTheSearchStillFinds(t *testing.T) {
	data := func(state string) *inboxData {
		d, err := httpx.DecodeLoose[inboxData]([]byte(`{"viewer": {"login": "me"},
			"mine": {"issueCount": 1, "nodes": [{"url": "https://github.com/example/app/pull/7", "number": 7, "state": "` + state + `", "headRefOid": "abc",
				"author": {"login": "me"}, "reviewDecision": "APPROVED", "mergeStateStatus": "CLEAN",
				"commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "SUCCESS"}}}]},
				"latestReviews": {"nodes": [{"state": "APPROVED", "submittedAt": "2026-10-18T10:00:00Z", "author": {"login": "ada"}, "commit": {"oid": "abc"}}]}}]},
			"requested": {"issueCount": 1, "nodes": [{"url": "https://github.com/example/app/pull/8", "number": 8, "state": "` + state + `", "author": {"login": "ada"},
				"viewerLatestReviewRequest": {"asCodeOwner": false, "requestedReviewer": {"__typename": "User"}}}]},
			"reviewing": {"issueCount": 1, "nodes": [{"url": "https://github.com/example/app/pull/9", "number": 9, "state": "` + state + `", "headRefOid": "new",
				"author": {"login": "ada"}, "viewerLatestReview": {"state": "COMMENTED", "submittedAt": "2026-10-18T10:00:00Z", "commit": {"oid": "old"}}}]}}`))
		if err != nil {
			t.Fatal(err)
		}
		return &d
	}
	for _, tc := range []struct {
		state string
		want  [3][]string // mine, requested, quiet
	}{
		{"OPEN", [3][]string{{"app/pull/7"}, {"app/pull/8"}, {"app/pull/9"}}},
		{"", [3][]string{{"app/pull/7"}, {"app/pull/8"}, {"app/pull/9"}}},
		{"MERGED", [3][]string{nil, nil, nil}},
		{"CLOSED", [3][]string{nil, nil, nil}},
	} {
		p := inboxClassify(data(tc.state), inboxLedger{}, inboxSearchSet{}, time.Time{})
		if got := [3][]string{inboxURLs(p.Mine), inboxURLs(p.Requested), inboxURLs(p.Quiet)}; !reflect.DeepEqual(got, tc.want) {
			t.Errorf("state %q: mine, requested, quiet %v, want %v", tc.state, got, tc.want)
		}
	}
}
