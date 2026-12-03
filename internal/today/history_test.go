//go:build darwin || linux

package today

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
)

// historyNow is when the history tests ask: Tuesday, October 20, 19:00:52 in New York, as the
// samples were taken. The history then begins on April 24, historyDefaultDays before.
var historyNow = time.Date(2026, 10, 20, 23, 0, 52, 0, time.UTC)

// historyOrg owns the PRs of the tests' ledger.
const historyOrg = "acme"

// historyGH answers the history's gh calls as GitHub would: each search a call reads gets its page
// from pages, keyed by the search string and the cursor it reads after ("" for its first page), and
// every answer reports left points of GitHub's budget. A page it does not have fails the call, and
// so does every call while fail is set. It keeps each call's argv. With a gate, each call waits for
// it (or for its context's end) first; called hears of each call as it starts.
type historyGH struct {
	mu     sync.Mutex
	pages  map[string]string
	left   int
	fail   *testkit.InboxAnswer
	calls  [][]string
	gate   chan struct{}
	called chan struct{}
	viewer string // whom GitHub answers for, when not the login the call names
}

func newHistoryGH() *historyGH { return &historyGH{pages: map[string]string{}, left: 4900} }

// page has the fake answer a search's page after a cursor.
func (g *historyGH) page(search, after, page string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.pages[search+"\x00"+after] = page
}

func (g *historyGH) run(ctx context.Context, argv []string) ([]byte, []byte, error) {
	g.mu.Lock()
	g.calls = append(g.calls, argv)
	gate, called, fail, left, viewer := g.gate, g.called, g.fail, g.left, g.viewer
	g.mu.Unlock()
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
	if fail != nil {
		return []byte(fail.Stdout), []byte(fail.Stderr), fail.Err
	}
	f := historyFields(argv)
	data := map[string]any{"viewer": map[string]string{"login": cmp.Or(viewer, f["login"])},
		"rateLimit": map[string]any{"cost": 1, "remaining": left, "resetAt": timex.RFC3339(historyNow.Add(30 * time.Minute))}}
	for _, s := range []struct{ field, read, after string }{{"merged", "readMerged", "mergedAfter"}, {"reviewed", "readReviewed", "reviewedAfter"}} {
		if f[s.read] != "true" {
			continue
		}
		g.mu.Lock()
		page, ok := g.pages[f[s.field]+"\x00"+f[s.after]]
		g.mu.Unlock()
		if !ok {
			return nil, []byte("the fake has no page of " + f[s.field] + " after " + f[s.after]), errors.New("exit status 1")
		}
		data[s.field] = json.RawMessage(page)
	}
	out, err := json.Marshal(map[string]any{"data": data})
	return out, nil, err
}

func (g *historyGH) count() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.calls)
}

// call is the typed fields of the nth call, from 0.
func (g *historyGH) call(n int) map[string]string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return historyFields(g.calls[n])
}

// historyFields are a gh call's typed fields, -f and -F, by name.
func historyFields(argv []string) map[string]string {
	out := map[string]string{}
	for i := 0; i+1 < len(argv); i++ {
		if argv[i] == "-f" || argv[i] == "-F" {
			name, value, _ := strings.Cut(argv[i+1], "=")
			out[name] = value
			i++
		}
	}
	return out
}

// historyPage is a search's page of PRs, and the cursor of its end when another page follows.
func historyPage(next string, nodes ...string) string {
	return fmt.Sprintf(`{"pageInfo": {"hasNextPage": %t, "endCursor": %q}, "nodes": [%s]}`, next != "", next, strings.Join(nodes, ", "))
}

// historyURL is the address of historyOrg's PR repo#N.
func historyURL(ref string) string {
	repo, n, _ := strings.Cut(ref, "#")
	return "https://github.com/" + historyOrg + "/" + repo + "/pull/" + n
}

// mergedNode is a PR of yours the merged search finds, merged and last updated at a time.
func mergedNode(ref, at string) string {
	return fmt.Sprintf(`{"url": %q, "title": "Change %s", "mergedAt": %q, "updatedAt": %q}`, historyURL(ref), ref, at, at)
}

// reviewedNode is another's PR the reviewed search finds, last updated at a time, with your reviews
// of it, each STATE@time.
func reviewedNode(ref, updated string, reviews ...string) string {
	var nodes []string
	for _, r := range reviews {
		state, at, _ := strings.Cut(r, "@")
		nodes = append(nodes, fmt.Sprintf(`{"submittedAt": %q, "state": %q}`, at, state))
	}
	return fmt.Sprintf(`{"url": %q, "title": "Change %s", "updatedAt": %q, "author": {"__typename": "User", "login": "bob"}, "reviews": {"nodes": [%s]}}`,
		historyURL(ref), ref, updated, strings.Join(nodes, ", "))
}

// historyEnv is a digester's history route on a clock of its own: its ledger in tickets, the inbox's
// file at inbox and the history's cache at cache, the server's inbox running gh through the fake.
type historyEnv struct {
	t       *testing.T
	d       *todayDigester
	ib      *github.InboxOps
	gh      *historyGH
	clock   *testkit.InboxClock
	mux     *http.ServeMux
	loc     *time.Location
	tickets string
	inbox   string
	cache   string
}

func newHistoryEnv(t *testing.T) *historyEnv {
	t.Helper()
	loc := todayLoc(t)
	dir := t.TempDir()
	t.Setenv("XDG_CACHE_HOME", filepath.Join(dir, "xdg")) // nothing reaches the user's cache
	s := server.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TicketsDir: filepath.Join(dir, "tickets")})
	e := &historyEnv{t: t, gh: newHistoryGH(), clock: &testkit.InboxClock{T: historyNow}, mux: http.NewServeMux(), loc: loc, tickets: s.Cfg.TicketsDir,
		inbox: filepath.Join(dir, "cache", github.InboxCacheName), cache: filepath.Join(dir, "cache", historyCacheName)}
	e.d = NewTodayDigester(s)
	e.d.Now, e.d.Loc, e.d.inbox, e.d.github.cachePath = e.clock.Now, loc, e.inbox, e.cache
	e.ib = github.InboxNewOps(s)
	e.ib.Now, e.ib.Run = e.clock.Now, e.gh.run
	github.InboxBySrv.Store(s, e.ib)
	t.Cleanup(func() {
		historyWait(e.d.github)
		github.InboxBySrv.Delete(s)
	})
	e.mux.HandleFunc("GET /api/today/history", e.d.handleHistory)
	return e
}

// historyWait waits for the history's fetch running, if one is.
func historyWait(h *historyOps) {
	h.mu.Lock()
	f := h.running
	h.mu.Unlock()
	if f != nil {
		<-f.Done
	}
}

func (e *historyEnv) get(query string) historyView {
	e.t.Helper()
	rec := testkit.Call(e.t, e.mux, "GET", "/api/today/history"+query, nil)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("GET /api/today/history%s: %d %s", query, rec.Code, rec.Body)
	}
	return testkit.Decode[historyView](e.t, rec)
}

// settled is the answer once the fetch a request started, if one did, ended.
func (e *historyEnv) settled() historyView {
	e.t.Helper()
	e.get("")
	historyWait(e.d.github)
	return e.get("")
}

// searches are the search strings of a span read in the orgs.
func (e *historyEnv) searches(leg historyLeg, orgs ...string) (merged, reviewed string) {
	return historySearches(orgs, leg, e.loc)
}

// firstDay is the start of the history's default first day, April 24, which the first fetch reads
// from.
func (e *historyEnv) firstDay() time.Time {
	return DayStartOf(DayAdd("2026-10-20", -historyDefaultDays), 8*time.Hour, e.loc)
}

// ledgerTonight writes a ledger like the samples': two tickets shipped today, each with its PR merged,
// a done one without a PR and one in review, started on August 27, the ledger's first day; in the
// archive, one shipped on the 16th, its PR merged the day before, and one archived after research,
// done without a PR.
func (e *historyEnv) ledgerTonight() {
	put := func(name, body string) { testkit.WriteFile(e.t, filepath.Join(e.tickets, name), body) }
	put("PROJ-1031.json", `{"key": "PROJ-1031", "status": "merged", "started": "2026-10-14", "completed": "2026-10-20",
		"repos": {"api": {"pr": "https://github.com/acme/api/pull/175", "state": "MERGED", "merged_at": "2026-10-20T18:07:42Z"}}}`)
	put("nt-update-api-doc.json", `{"key": "nt-update-api-doc", "status": "done", "started": "2026-10-16",
		"completed": "2026-10-20", "repos": {"docs": {"pr": "https://github.com/acme/docs/pull/214", "state": "MERGED", "merged_at": "2026-10-20T17:36:00Z"}}}`)
	put("nt-write-notes.json", `{"key": "nt-write-notes", "status": "done", "started": "2026-10-20", "completed": "2026-10-20"}`)
	put("PROJ-1003.json", `{"key": "PROJ-1003", "status": "in-review", "started": "2026-08-27",
		"repos": {"api": {"pr": "https://github.com/acme/api/pull/189", "state": "OPEN"}}}`)
	put("archive/PROJ-1017.json", `{"key": "PROJ-1017", "status": "done", "started": "2026-10-01", "completed": "2026-10-16",
		"repos": {"worker": {"pr": "https://github.com/acme/worker/pull/266", "state": "MERGED", "merged_at": "2026-10-15T20:00:00Z"}}}`)
	put("archive/PROJ-1020.json", `{"key": "PROJ-1020", "status": "done", "started": "2026-10-13", "completed": "2026-10-13"}`)
}

// inboxTonight writes the inbox's file of tonight, as the samples' reads: from its lookback on
// Monday the 12th to its fetch, api#175, which the ledger records too, and web#254 merged
// today, web#254 opened, and jobs#206 reviewed.
func (e *historyEnv) inboxTonight() {
	p := github.InboxEmpty()
	p.Login, p.Lookback, p.FetchedAt = "me", "2026-10-12T18:19:03-04:00", "2026-10-20T22:19:12Z"
	p.Activity = []github.InboxEvent{
		{At: "2026-10-20T22:13:47Z", Kind: github.InboxReviewed, State: "APPROVED", URL: historyURL("jobs#206"), Title: "Run the report tests", Author: "bob"},
		{At: "2026-10-20T20:43:34Z", Kind: github.InboxMerged, URL: historyURL("web#254"), Title: "Clarify the invoice wording"},
		{At: "2026-10-20T19:15:16Z", Kind: github.InboxOpened, URL: historyURL("web#254"), Title: "Clarify the invoice wording"},
		{At: "2026-10-20T18:07:42Z", Kind: github.InboxMerged, URL: historyURL("api#175"), Title: "Export invoices as CSV"},
	}
	data, err := json.Marshal(p)
	if err != nil {
		e.t.Fatal(err)
	}
	testkit.WriteFile(e.t, e.inbox, string(data))
}

// cacheTonight writes the history's cache of a fetch begun two minutes before now, having read whole
// from October 1 to this noon: web#250 merged on the 9th, infra#227 reviewed twice on the
// 19th, and api#187 on the 19th and today.
func (e *historyEnv) cacheTonight() {
	review := func(ref, at, state string) string {
		return fmt.Sprintf(`{"url": %q, "title": "Change %s", "author": "bob", "submittedAt": %q, "state": %q}`, historyURL(ref), ref, at, state)
	}
	testkit.WriteFile(e.t, e.cache, `{"login": "me", "from": "2026-10-01T12:00:00Z", "to": "2026-10-20T16:00:00Z", "fetchedAt": "2026-10-20T22:59:00Z",
		"merged": [{"url": "`+historyURL("web#250")+`", "title": "Change web#250", "mergedAt": "2026-10-09T15:00:00Z"}],
		"reviews": [`+strings.Join([]string{review("infra#227", "2026-10-19T14:50:00Z", "COMMENTED"), review("infra#227", "2026-10-19T15:07:00Z", "APPROVED"),
		review("api#187", "2026-10-19T16:36:00Z", "APPROVED"), review("api#187", "2026-10-20T13:00:00Z", "COMMENTED")}, ", ")+`]}`)
}

// historyCounts sums up a day of an answer: its shipped, merged and reviews, "-" for one no source
// reaches and "≥" before a floor.
func historyCounts(t *testing.T, v historyView, day string) string {
	t.Helper()
	for _, d := range v.Days {
		if d.Day != day {
			continue
		}
		word := func(name string, n *int) string {
			switch {
			case n == nil:
				return "-"
			case slices.Contains(d.Partial, name):
				return "≥" + strconv.Itoa(*n)
			}
			return strconv.Itoa(*n)
		}
		return word("shipped", d.Shipped) + " " + word("merged", d.Merged) + " " + word("reviews", d.Reviews)
	}
	t.Fatalf("no day %s from %s to %s", day, v.From, v.Day)
	return ""
}

// historyKeysOf is a day's keys of an answer.
func historyKeysOf(t *testing.T, v historyView, day string) historyKeys {
	t.Helper()
	for _, d := range v.Days {
		if d.Day == day {
			return d.Keys
		}
	}
	t.Fatalf("no day %s", day)
	return historyKeys{}
}

// Shipped counts the tickets of the ledger and its archive merged or done, on their completed day,
// from the first day a ticket of either started; an archived ticket that never merged a PR was not
// shipped. Without GitHub's part yet, merged is the ledger's floor and reviews are not recorded.
func TestHistoryShipped(t *testing.T) {
	e := newHistoryEnv(t)
	e.ledgerTonight()
	v := e.get("")
	if v.Day != "2026-10-20" || v.From != "2026-04-24" || len(v.Days) != 180 || v.Days[0].Day != "2026-04-24" || v.Days[179].Day != "2026-10-20" {
		t.Fatalf("days %s to %s, %d of them", v.From, v.Day, len(v.Days))
	}
	if v.Reach != (historyReach{Shipped: "2026-08-27"}) || v.GitHub != (historyGitHub{Backfill: historyPending}) || e.gh.count() != 0 {
		t.Errorf("reach %+v, github %+v, %d calls: no login, nothing read", v.Reach, v.GitHub, e.gh.count())
	}
	for day, want := range map[string]string{"2026-10-20": "3 ≥2 -", "2026-10-19": "0 ≥0 -", "2026-10-16": "1 ≥0 -", "2026-10-15": "0 ≥1 -",
		"2026-10-13": "0 ≥0 -", "2026-08-27": "0 ≥0 -", "2026-08-26": "- - -", "2026-04-24": "- - -"} {
		if got := historyCounts(t, v, day); got != want {
			t.Errorf("%s: %s, want %s", day, got, want)
		}
	}
	if got := historyKeysOf(t, v, "2026-10-20"); !slices.Equal(got.Shipped, []string{"PROJ-1031", "nt-update-api-doc", "nt-write-notes"}) ||
		!slices.Equal(got.Merged, []string{"docs#214", "api#175"}) || got.Reviews == nil {
		t.Errorf("today's keys %+v", got)
	}
}

// Merged takes each PR once by its address from the ledger, the inbox's activity and the history's
// cache, whole where GitHub's part read the day, a floor of the ledger's before; reviews count the
// PRs reviewed each day once, not recorded before GitHub's part reaches. The inbox's activity is kept
// in the cache, and the span it read whole joins the cache's.
func TestHistoryJoinsTheSources(t *testing.T) {
	e := newHistoryEnv(t)
	e.ledgerTonight()
	e.inboxTonight()
	e.cacheTonight()
	v := e.get("")
	if v.Reach != (historyReach{Shipped: "2026-08-27", Merged: "2026-10-01", Reviews: "2026-10-01"}) {
		t.Errorf("reach %+v", v.Reach)
	}
	if want := (historyGitHub{From: "2026-10-01T12:00:00Z", FetchedAt: "2026-10-20T22:19:12Z", Backfill: historyPending}); v.GitHub != want || e.gh.count() != 0 {
		t.Errorf("github %+v, %d calls; want %+v and none within inboxTTL of the cache's fetch", v.GitHub, e.gh.count(), want)
	}
	for day, want := range map[string]string{"2026-10-20": "3 3 2", "2026-10-19": "0 0 2", "2026-10-15": "0 1 0", "2026-10-09": "0 1 0",
		"2026-10-01": "0 0 0", "2026-09-30": "0 ≥0 -", "2026-08-26": "- - -"} {
		if got := historyCounts(t, v, day); got != want {
			t.Errorf("%s: %s, want %s", day, got, want)
		}
	}
	if got := historyKeysOf(t, v, "2026-10-20"); !slices.Equal(got.Merged, []string{"docs#214", "api#175", "web#254"}) ||
		!slices.Equal(got.Reviews, []string{"api#187", "jobs#206"}) {
		t.Errorf("today's keys %+v", got)
	}
	if got := historyKeysOf(t, v, "2026-10-19"); !slices.Equal(got.Reviews, []string{"infra#227", "api#187"}) {
		t.Errorf("the 19th's reviews %q", got.Reviews)
	}
	kept, err := httpx.DecodeLoose[historyCache]([]byte(testkit.ReadText(t, e.cache)))
	if err != nil {
		t.Fatal(err)
	}
	urls := func(prs []historyPR) []string {
		var out []string
		for _, pr := range prs {
			out = append(out, pr.URL)
		}
		return out
	}
	if kept.From != "2026-10-01T12:00:00Z" || kept.To != "2026-10-20T22:19:12Z" || kept.FetchedAt != "2026-10-20T22:59:00Z" || len(kept.Reviews) != 5 ||
		!slices.Equal(urls(kept.Merged), []string{historyURL("web#250"), historyURL("api#175"), historyURL("web#254")}) {
		t.Errorf("the cache keeps %+v", kept)
	}
}

// The first fetch reads each search page by page, the cursor a typed field, a call reading only the
// searches with pages left; once both reached their end it read back to the first day.
func TestHistoryReadsPagesByCursor(t *testing.T) {
	e := newHistoryEnv(t)
	e.inboxTonight()
	merged, reviewed := e.searches(historyLeg{from: e.firstDay()})
	e.gh.page(merged, "", historyPage("m1", mergedNode("api#200", "2026-06-02T15:00:00Z")))
	e.gh.page(merged, "m1", historyPage("", mergedNode("worker#258", "2026-05-12T15:00:00Z")))
	e.gh.page(reviewed, "", historyPage("", reviewedNode("jobs#103", "2026-06-03T15:00:00Z", "COMMENTED@2026-06-01T14:00:00Z", "APPROVED@2026-06-01T15:00:00Z")))
	v := e.settled()
	if n := e.gh.count(); n != 2 {
		t.Fatalf("%d calls, want 2", n)
	}
	first, second := e.gh.call(0), e.gh.call(1)
	if first["readMerged"] != "true" || first["readReviewed"] != "true" || first["mergedAfter"] != "" || first["login"] != "me" {
		t.Errorf("the first call %v", first)
	}
	if second["readMerged"] != "true" || second["mergedAfter"] != "m1" || second["readReviewed"] != "false" {
		t.Errorf("the second call %v", second)
	}
	if v.GitHub.Backfill != historyDone || v.Reach.Merged != "2026-04-24" || v.GitHub.From != "2026-04-24T12:00:00Z" || v.GitHub.FetchedAt != "2026-10-20T23:00:52Z" {
		t.Errorf("reach %+v, github %+v", v.Reach, v.GitHub)
	}
	for day, want := range map[string]string{"2026-06-02": "- 1 0", "2026-06-01": "- 0 1", "2026-05-12": "- 1 0", "2026-10-20": "- 2 1", "2026-04-24": "- 0 0"} {
		if got := historyCounts(t, v, day); got != want {
			t.Errorf("%s: %s, want %s", day, got, want)
		}
	}
}

// The calls are one read-only query whose searches GitHub can answer: no OR or brackets, sorted by
// update, the orgs, times, cursors and your login only ever as typed field values.
func TestHistoryCallIsOneReadOnlyQuery(t *testing.T) {
	if strings.Contains(strings.ToLower(historyQuery), "mutation") {
		t.Error("the query holds a mutation")
	}
	for _, v := range []string{"is:pr", "org:", "@me", ">="} {
		if strings.Contains(historyQuery, v) {
			t.Errorf("the query holds a search value, %q", v)
		}
	}
	zone := time.FixedZone("EDT", -4*60*60)
	from, to := time.Date(2026, 4, 24, 12, 0, 0, 0, time.UTC), time.Date(2026, 6, 2, 15, 0, 0, 0, time.UTC)
	merged, reviewed := historySearches([]string{"acme", "example"}, historyLeg{from: from}, zone)
	if merged != "is:pr author:@me is:merged org:acme org:example merged:>=2026-04-24T08:00:00-04:00 sort:updated-desc" ||
		reviewed != "is:pr reviewed-by:@me -author:@me org:acme org:example updated:>=2026-04-24T08:00:00-04:00 sort:updated-desc" {
		t.Errorf("open searches:\n%s\n%s", merged, reviewed)
	}
	merged, reviewed = historySearches(nil, historyLeg{from: from, to: to}, zone)
	if merged != "is:pr author:@me is:merged merged:2026-04-24T08:00:00-04:00..2026-06-02T11:00:00-04:00 sort:updated-desc" ||
		reviewed != "is:pr reviewed-by:@me -author:@me updated:2026-04-24T08:00:00-04:00..2026-06-02T11:00:00-04:00 sort:updated-desc" {
		t.Errorf("searches of a span:\n%s\n%s", merged, reviewed)
	}
	for _, q := range []string{merged, reviewed} {
		if strings.Contains(q, " OR ") || strings.ContainsAny(q, "()") {
			t.Errorf("search %q holds OR or brackets", q)
		}
	}
	want := []string{"gh", "api", "graphql", "-f", "query=" + historyQuery, "-f", "login=me", "-f", "merged=" + merged, "-f", "reviewed=" + reviewed,
		"-F", "readMerged=false", "-F", "readReviewed=true", "-f", "reviewedAfter=Y3Vyc29yOjUw"}
	if got := historyArgs("me", historyAsk{search: merged}, historyAsk{search: reviewed, after: "Y3Vyc29yOjUw", read: true}); !slices.Equal(got, want) {
		t.Errorf("argv:\n got %q\nwant %q", got, want)
	}
}

// Below inboxRateFloor points left, by the inbox's reading or the history's own, nothing fetches until
// GitHub's budget resets: not a first fetch, and not the next page of one running.
func TestHistoryWaitsForGitHubsBudget(t *testing.T) {
	e := newHistoryEnv(t)
	e.inboxTonight()
	e.ib.Mu.Lock()
	e.ib.Rate = github.InboxRate{Remaining: 120, ResetAt: timex.RFC3339(historyNow.Add(20 * time.Minute))}
	e.ib.Mu.Unlock()
	if v := e.settled(); v.GitHub.Backfill != historyPending || e.gh.count() != 0 {
		t.Fatalf("with the inbox's budget low: %+v, %d calls", v.GitHub, e.gh.count())
	}
	e.clock.Advance(21 * time.Minute)
	e.gh.mu.Lock()
	e.gh.left = 120
	e.gh.mu.Unlock()
	merged, reviewed := e.searches(historyLeg{from: e.firstDay()})
	e.gh.page(merged, "", historyPage("m1", mergedNode("api#200", "2026-06-02T15:00:00Z")))
	e.gh.page(reviewed, "", historyPage(""))
	if v := e.settled(); v.GitHub.Backfill != historyPending || e.gh.count() != 1 || v.Reach.Merged != "2026-06-03" || historyCounts(t, v, "2026-06-03") != "- 0 0" ||
		historyCounts(t, v, "2026-06-02") != "- - -" {
		t.Errorf("a page leaving the budget low: %+v, reach %+v, %d calls", v.GitHub, v.Reach, e.gh.count())
	}
	e.clock.Advance(github.InboxTTL)
	if e.settled(); e.gh.count() != 1 {
		t.Errorf("fetched with the history's own budget low: %d calls", e.gh.count())
	}
}

// A fetch that fails keeps the cache as it was and says why; it is tried again after InboxErrTTL, not
// before (the answer kept todayCacheFor meanwhile).
func TestHistoryKeepsTheCacheOfAFailedFetch(t *testing.T) {
	e := newHistoryEnv(t)
	e.cacheTonight()
	before := testkit.ReadText(t, e.cache)
	e.clock.Advance(github.InboxTTL)
	e.gh.fail = &testkit.InboxAnswer{Stderr: "To get started with GitHub CLI, please run:  gh auth login", Err: errors.New("exit status 4")}
	v := e.settled()
	if v.GitHub.Backfill != historyFailed || v.GitHub.Error != "gh is not logged in to github.com, or its token expired: run gh auth login" || e.gh.count() != 1 {
		t.Fatalf("after a failure: %+v, %d calls", v.GitHub, e.gh.count())
	}
	if historyCounts(t, v, "2026-10-09") != "- 1 0" || historyCounts(t, v, "2026-10-19") != "- 0 2" || testkit.ReadText(t, e.cache) != before {
		t.Errorf("the cache was not kept: %s, %s", historyCounts(t, v, "2026-10-09"), historyCounts(t, v, "2026-10-19"))
	}
	e.clock.Advance(github.InboxErrTTL - time.Second)
	if e.settled(); e.gh.count() != 1 {
		t.Errorf("tried again too soon: %d calls", e.gh.count())
	}
	e.clock.Advance(todayCacheFor)
	if v := e.settled(); e.gh.count() != 2 || v.GitHub.Backfill != historyFailed {
		t.Errorf("after inboxErrTTL: %d calls, %+v", e.gh.count(), v.GitHub)
	}
}

// A fetch reads from historyOverlap before the last began, at most every InboxTTL (the answer kept
// todayCacheFor meanwhile); one cut short by its pages read whole from the oldest update it read,
// and the next reads back on from there to the first day.
func TestHistoryReadsOnFromTheLastFetch(t *testing.T) {
	e := newHistoryEnv(t)
	testkit.WriteFile(t, e.cache, `{"login": "me"}`)
	e.d.github.pages = 2
	merged, reviewed := e.searches(historyLeg{from: e.firstDay()})
	e.gh.page(merged, "", historyPage("m1", mergedNode("api#204", "2026-09-01T15:00:00Z")))
	e.gh.page(merged, "m1", historyPage("m2", mergedNode("api#200", "2026-06-02T15:00:00Z")))
	e.gh.page(reviewed, "", historyPage("", reviewedNode("jobs#103", "2026-06-03T15:00:00Z", "APPROVED@2026-06-01T15:00:00Z")))
	v := e.settled()
	if v.GitHub.Backfill != historyPending || v.GitHub.From != "2026-06-02T15:00:00Z" || v.Reach.Merged != "2026-06-03" || e.gh.count() != 2 {
		t.Fatalf("a backfill cut after two pages: %+v, reach %+v, %d calls", v.GitHub, v.Reach, e.gh.count())
	}
	e.clock.Advance(github.InboxTTL - time.Second)
	if e.settled(); e.gh.count() != 2 {
		t.Errorf("fetched within inboxTTL: %d calls", e.gh.count())
	}
	e.clock.Advance(todayCacheFor)
	recentMerged, recentReviewed := e.searches(historyLeg{from: historyNow.Add(-historyOverlap)})
	backMerged, backReviewed := e.searches(historyLeg{from: e.firstDay(), to: timex.ParseRFC3339("2026-06-02T15:00:00Z")})
	e.gh.page(recentMerged, "", historyPage(""))
	e.gh.page(recentReviewed, "", historyPage("", reviewedNode("api#187", "2026-10-20T13:00:00Z", "COMMENTED@2026-10-20T13:00:00Z")))
	e.gh.page(backMerged, "", historyPage("", mergedNode("worker#258", "2026-05-12T15:00:00Z")))
	e.gh.page(backReviewed, "", historyPage(""))
	v = e.settled()
	if v.GitHub.Backfill != historyDone || v.Reach.Merged != "2026-04-24" || e.gh.count() != 4 {
		t.Fatalf("after the next fetch: %+v, reach %+v, %d calls", v.GitHub, v.Reach, e.gh.count())
	}
	for day, want := range map[string]string{"2026-10-20": "- 0 1", "2026-09-01": "- 1 0", "2026-06-02": "- 1 0", "2026-05-12": "- 1 0"} {
		if got := historyCounts(t, v, day); got != want {
			t.Errorf("%s: %s, want %s", day, got, want)
		}
	}
}

// from is a day, by default historyDefaultDays before today, never more than historyMaxDays before it
// nor after it.
func TestHistoryFromIsClamped(t *testing.T) {
	e := newHistoryEnv(t)
	for query, want := range map[string]string{"": "2026-04-24", "?from=2025-01-01": "2025-09-15", "?from=2026-10-01": "2026-10-01", "?from=2027-01-01": "2026-10-20"} {
		v := e.get(query)
		if days := int(DayDate("2026-10-20").Sub(DayDate(want)).Hours()/24) + 1; v.From != want || len(v.Days) != days || v.Days[0].Day != want {
			t.Errorf("%q: from %s, %d days; want %s, %d", query, v.From, len(v.Days), want, days)
		}
	}
	if rec := testkit.Call(t, e.mux, "GET", "/api/today/history?from=10/01/2026", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad from: code %d", rec.Code)
	}
}

// A request answers at once while the backfill runs, GitHub's part then the inbox's alone: whole from
// the day after its lookback began.
func TestHistoryAnswersBeforeTheBackfillEnds(t *testing.T) {
	e := newHistoryEnv(t)
	e.inboxTonight()
	merged, reviewed := e.searches(historyLeg{from: e.firstDay()})
	e.gh.page(merged, "", historyPage("", mergedNode("api#200", "2026-06-02T15:00:00Z")))
	e.gh.page(reviewed, "", historyPage(""))
	e.gh.gate, e.gh.called = make(chan struct{}), make(chan struct{}, 1)
	v := e.get("")
	if want := (historyGitHub{From: "2026-10-12T22:19:03Z", FetchedAt: "2026-10-20T22:19:12Z", Backfill: historyRunning}); v.GitHub != want ||
		v.Reach.Merged != "2026-10-13" || v.Reach.Reviews != "2026-10-13" {
		t.Errorf("while the backfill runs: %+v, reach %+v", v.GitHub, v.Reach)
	}
	if historyCounts(t, v, "2026-10-20") != "- 2 1" || historyCounts(t, v, "2026-10-12") != "- - -" || historyCounts(t, v, "2026-06-02") != "- - -" {
		t.Errorf("while the backfill runs: %s, %s", historyCounts(t, v, "2026-10-20"), historyCounts(t, v, "2026-06-02"))
	}
	<-e.gh.called
	close(e.gh.gate)
	historyWait(e.d.github)
	if v := e.get(""); v.GitHub.Backfill != historyDone || v.Reach.Merged != "2026-04-24" || historyCounts(t, v, "2026-06-02") != "- 1 0" {
		t.Errorf("once it ended: %+v, reach %+v", v.GitHub, v.Reach)
	}
}

// The answer is kept todayCacheFor: a ticket shipped within it shows after it.
func TestHistoryAnswerIsKept(t *testing.T) {
	e := newHistoryEnv(t)
	e.ledgerTonight()
	if got := historyCounts(t, e.get(""), "2026-10-20"); got != "3 ≥2 -" {
		t.Fatalf("today: %s", got)
	}
	testkit.WriteFile(t, filepath.Join(e.tickets, "nt-more.json"), `{"key": "nt-more", "status": "done", "started": "2026-10-20", "completed": "2026-10-20"}`)
	if got := historyCounts(t, e.get(""), "2026-10-20"); got != "3 ≥2 -" {
		t.Errorf("within todayCacheFor: %s", got)
	}
	e.clock.Advance(todayCacheFor)
	if got := historyCounts(t, e.get(""), "2026-10-20"); got != "4 ≥2 -" {
		t.Errorf("after todayCacheFor: %s", got)
	}
}

// The history's cache is written after a fetch, through a temporary file, and read on first use:
// a restart within InboxTTL of the last fetch reads nothing from GitHub.
func TestHistoryKeepsItsCacheOnDisk(t *testing.T) {
	e := newHistoryEnv(t)
	e.inboxTonight()
	merged, reviewed := e.searches(historyLeg{from: e.firstDay()})
	e.gh.page(merged, "", historyPage("", mergedNode("api#200", "2026-06-02T15:00:00Z")))
	e.gh.page(reviewed, "", historyPage("", reviewedNode("jobs#103", "2026-06-03T15:00:00Z", "APPROVED@2026-06-01T15:00:00Z")))
	want := e.settled()
	kept, err := httpx.DecodeLoose[historyCache]([]byte(testkit.ReadText(t, e.cache)))
	if err != nil {
		t.Fatal(err)
	}
	if kept.Login != "me" || kept.From != "2026-04-24T12:00:00Z" || kept.To != "2026-10-20T23:00:52Z" || kept.FetchedAt != "2026-10-20T23:00:52Z" ||
		len(kept.Merged) != 3 || len(kept.Reviews) != 2 {
		t.Errorf("history.json holds %+v", kept)
	}
	if matches, _ := filepath.Glob(e.cache + ".*.tmp"); len(matches) > 0 {
		t.Errorf("temporary files left: %v", matches)
	}

	restarted := newHistoryEnv(t)
	restarted.d.github.cachePath, restarted.d.inbox = e.cache, e.inbox
	restarted.clock.Advance(time.Minute)
	v := restarted.settled()
	if restarted.gh.count() != 0 || v.GitHub != want.GitHub || historyCounts(t, v, "2026-06-02") != "- 1 0" || historyCounts(t, v, "2026-06-01") != "- 0 1" {
		t.Errorf("after a restart: %d calls, %+v", restarted.gh.count(), v.GitHub)
	}
}

// Without the inbox, as where the terminals are not, GitHub's part is off: nothing is read from
// GitHub, merged is the ledger's floor and reviews are not recorded. The route is only where the
// terminals are.
func TestHistoryOffWithoutTerminals(t *testing.T) {
	e := newHistoryEnv(t)
	github.InboxBySrv.Delete(e.d.s)
	e.ledgerTonight()
	e.inboxTonight()
	v := e.settled()
	if v.GitHub != (historyGitHub{Backfill: historyOff}) || v.Reach.Reviews != "" || e.gh.count() != 0 || historyCounts(t, v, "2026-10-20") != "3 ≥2 -" {
		t.Errorf("off: %+v, reach %+v, %d calls, today %s", v.GitHub, v.Reach, e.gh.count(), historyCounts(t, v, "2026-10-20"))
	}
	for listen, code := range map[string]int{"127.0.0.1:7878": http.StatusOK, "0.0.0.0:7878": http.StatusNotFound} {
		mux := http.NewServeMux()
		registerToday(server.ServerWith(&configpkg.Config{Listen: listen, TicketsDir: t.TempDir()}), mux)
		if rec := testkit.Call(t, mux, "GET", "/api/today/history", nil); rec.Code != code {
			t.Errorf("listen %s: code %d, want %d", listen, rec.Code, code)
		}
	}
}

// While GitHub is off, GitHub's part is off as without the inbox: nothing is read from GitHub, merged
// is the ledger's floor and reviews are not recorded.
func TestHistoryOffWithoutGitHub(t *testing.T) {
	e := newHistoryEnv(t)
	e.d.s.Cfg.Tools = &configpkg.ToolsFound{Twg: true}
	e.ledgerTonight()
	e.inboxTonight()
	v := e.settled()
	if v.GitHub != (historyGitHub{Backfill: historyOff}) || v.Reach.Reviews != "" || e.gh.count() != 0 || historyCounts(t, v, "2026-10-20") != "3 ≥2 -" {
		t.Errorf("off: %+v, reach %+v, %d calls, today %s", v.GitHub, v.Reach, e.gh.count(), historyCounts(t, v, "2026-10-20"))
	}
}

// What the cache holds whole grows by each span read whole: the two joined when they meet, the later
// alone when they do not, an earlier span apart left out, and an empty one changing nothing.
func TestHistoryCover(t *testing.T) {
	day := func(d int) time.Time { return time.Date(2026, 10, d, 12, 0, 0, 0, time.UTC) }
	for _, tc := range []struct {
		name             string
		from, to         int
		wantFrom, wantTo int
		changed          bool
	}{
		{"meeting its start", 1, 5, 1, 20, true},
		{"within it", 6, 9, 5, 20, false},
		{"past its end", 18, 25, 5, 25, true},
		{"later, apart", 22, 25, 22, 25, true},
		{"earlier, apart", 1, 3, 5, 20, false},
		{"empty", 9, 9, 5, 20, false},
	} {
		c := historyCache{From: timex.RFC3339(day(5)), To: timex.RFC3339(day(20))}
		if changed := c.cover(day(tc.from), day(tc.to)); changed != tc.changed || c.From != timex.RFC3339(day(tc.wantFrom)) || c.To != timex.RFC3339(day(tc.wantTo)) {
			t.Errorf("%s: %s to %s, changed %v", tc.name, c.From, c.To, changed)
		}
	}
	var empty historyCache
	if !empty.cover(day(1), day(2)) || empty.From != timex.RFC3339(day(1)) || empty.To != timex.RFC3339(day(2)) {
		t.Errorf("a first span: %+v", empty)
	}
}

// A day is whole from a time on when the time is its start; else the next day is the first whole.
func TestHistoryWholeFrom(t *testing.T) {
	loc := todayLoc(t)
	for at, want := range map[string]string{"2026-10-12 18:19": "2026-10-13", "2026-10-13 08:00": "2026-10-13", "2026-10-13 03:00": "2026-10-13",
		"2026-10-13 08:01": "2026-10-14"} {
		if got := historyWholeFrom(todayLocal(t, loc, at), 8*time.Hour, loc); got != want {
			t.Errorf("from %s: %s, want %s", at, got, want)
		}
	}
}

// A past day GitHub's part read only partway is no whole day, as the first day it reads partway is
// not: merged the ledger's floor with GitHub's merges, reviews not recorded. Only today counts as
// whole when read so far.
func TestHistoryPastDayReadPartway(t *testing.T) {
	e := newHistoryEnv(t)
	e.ledgerTonight()
	testkit.WriteFile(t, e.cache, `{"login": "me", "from": "2026-10-01T12:00:00Z", "to": "2026-10-19T15:00:00Z", "fetchedAt": "2026-10-19T15:00:00Z",
		"merged": [{"url": "`+historyURL("api#115")+`", "title": "Change api#115", "mergedAt": "2026-10-19T13:00:00Z"}],
		"reviews": [{"url": "`+historyURL("infra#227")+`", "title": "Change infra#227", "author": "bob", "submittedAt": "2026-10-19T14:00:00Z", "state": "APPROVED"},
			{"url": "`+historyURL("api#187")+`", "title": "Change api#187", "author": "bob", "submittedAt": "2026-10-18T15:00:00Z", "state": "APPROVED"}]}`)
	e.gh.fail = &testkit.InboxAnswer{Stderr: "error connecting to api.github.com", Err: errors.New("exit status 1")}
	v := e.settled()
	if v.Reach.Merged != "2026-10-01" || v.GitHub.FetchedAt != "2026-10-19T15:00:00Z" || v.GitHub.Backfill != historyFailed {
		t.Errorf("reach %+v, github %+v", v.Reach, v.GitHub)
	}
	for day, want := range map[string]string{"2026-10-18": "0 0 1", "2026-10-19": "0 ≥1 -", "2026-10-20": "3 ≥2 -"} {
		if got := historyCounts(t, v, day); got != want {
			t.Errorf("%s: %s, want %s", day, got, want)
		}
	}
}

// A fetch still running when gh's login changes keeps nothing of what it read: the history becomes
// the new login's, read afresh, and never holds the old login's merges and reviews as its own, nor
// marks them read.
func TestHistoryKeepsNothingOfAnotherLoginsFetch(t *testing.T) {
	e := newHistoryEnv(t)
	e.inboxTonight()
	merged, reviewed := e.searches(historyLeg{from: e.firstDay()})
	e.gh.page(merged, "", historyPage("", mergedNode("api#200", "2026-06-02T15:00:00Z")))
	e.gh.page(reviewed, "", historyPage("", reviewedNode("jobs#103", "2026-06-03T15:00:00Z", "APPROVED@2026-06-01T15:00:00Z")))
	e.gh.gate, e.gh.called = make(chan struct{}), make(chan struct{}, 1)
	e.get("")
	<-e.gh.called
	p := github.InboxEmpty()
	p.Login, p.Lookback, p.FetchedAt = "other", "2026-10-12T18:19:03-04:00", "2026-10-20T22:58:00Z"
	data, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, e.inbox, string(data))
	e.clock.Advance(todayCacheFor)
	if v := e.get(""); v.GitHub.Backfill != historyRunning {
		t.Fatalf("while the old login's fetch runs: %+v", v.GitHub)
	}
	e.gh.mu.Lock()
	e.gh.called = nil
	e.gh.mu.Unlock()
	close(e.gh.gate)
	historyWait(e.d.github)
	kept, err := httpx.DecodeLoose[historyCache]([]byte(testkit.ReadText(t, e.cache)))
	if err != nil {
		t.Fatal(err)
	}
	if kept.Login != "other" || len(kept.Merged) != 0 || len(kept.Reviews) != 0 || kept.FetchedAt != "" || kept.From != "2026-10-12T22:19:03Z" {
		t.Errorf("the cache after the old login's fetch ended: %+v", kept)
	}
	if v := e.settled(); e.gh.count() != 2 || v.GitHub.Backfill != historyDone || v.GitHub.Error != "" {
		t.Errorf("the new login's history: %d calls, %+v", e.gh.count(), v.GitHub)
	}
}

// An answer GitHub gives for someone other than the history's login fails the fetch: its searches of
// @me would be another's history.
func TestHistoryRefusesAnotherViewersAnswer(t *testing.T) {
	e := newHistoryEnv(t)
	e.inboxTonight()
	merged, reviewed := e.searches(historyLeg{from: e.firstDay()})
	e.gh.page(merged, "", historyPage("", mergedNode("api#200", "2026-06-02T15:00:00Z")))
	e.gh.page(reviewed, "", historyPage(""))
	e.gh.viewer = "other"
	v := e.settled()
	if v.GitHub.Backfill != historyFailed || v.GitHub.Error != "gh is logged in as other, not me, whose history this is" || historyCounts(t, v, "2026-06-02") != "- - -" {
		t.Errorf("an answer for another: %+v, June 2 %s", v.GitHub, historyCounts(t, v, "2026-06-02"))
	}
}
