//go:build darwin || linux

package review

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// The teams of the fixtures: yours, Platform, and another.
const (
	reviewsPlatform  = "00000000-0000-4000-8000-000000000001"
	reviewsReports   = "00000000-0000-4000-8000-000000000002"
	reviewsTeamField = "customfield_10100"
	reviewsHead      = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	reviewsOldHead   = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
)

// reviewsPRSpec is a PR as a fixture gives it; the node it makes has GitHub's fields.
type reviewsPRSpec struct {
	repo      string
	n         int
	title     string
	branch    string
	author    string
	draft     bool
	created   string
	review    string // your latest review's state, "" for none
	reviewOn  string // the commit it was of, reviewsHead unless set
	reviewAt  string
	requested bool
	askedAt   string // when your review was last asked for (a timeline event), "" for none
	rollup    string
	mergedAt  string   // "" while open
	closedAt  string   // "" while open
	others    []string // the latest reviews, each "login STATE submittedAt"
	updated   string   // reviewsUpdated unless set
}

const reviewsUpdated = "2026-11-10T10:00:00Z"

func (p reviewsPRSpec) url() string { return fmt.Sprintf("https://github.com/%s/pull/%d", p.repo, p.n) }

func (p reviewsPRSpec) id() string {
	return "PR_" + strings.ReplaceAll(p.repo, "/", "_") + fmt.Sprintf("_%d", p.n)
}

// node is the PR as a search reads it.
func (p reviewsPRSpec) node() map[string]any {
	n := map[string]any{"id": p.id(), "url": p.url(), "number": p.n, "title": p.title, "isDraft": p.draft, "createdAt": cmpOr(p.created, "2026-11-01T10:00:00Z"),
		"updatedAt": cmp.Or(p.updated, reviewsUpdated), "mergedAt": nil, "reviewDecision": "REVIEW_REQUIRED",
		"headRefName": cmpOr(p.branch, "feature"), "headRefOid": reviewsHead, "baseRefName": "main",
		"repository": map[string]any{"nameWithOwner": p.repo}, "author": map[string]any{"__typename": "User", "login": cmpOr(p.author, "bob")},
		"labels":             map[string]any{"nodes": []any{map[string]any{"name": "high"}}},
		"viewerLatestReview": nil, "viewerLatestReviewRequest": nil}
	if p.review != "" {
		n["viewerLatestReview"] = map[string]any{"state": p.review, "submittedAt": cmpOr(p.reviewAt, "2026-11-08T10:00:00Z"),
			"commit": map[string]any{"oid": cmpOr(p.reviewOn, reviewsHead)}}
	}
	if p.mergedAt != "" {
		n["mergedAt"] = p.mergedAt
	}
	if p.closedAt != "" {
		n["closedAt"] = p.closedAt
	}
	if p.requested {
		n["viewerLatestReviewRequest"] = map[string]any{"asCodeOwner": false}
	}
	if p.askedAt != "" {
		n["timelineItems"] = map[string]any{"nodes": []any{map[string]any{"__typename": "ReviewRequestedEvent", "createdAt": p.askedAt,
			"requestedReviewer": map[string]any{"__typename": "User", "login": "alice"}}}}
	}
	return n
}

// detail is the PR as a detail call reads it.
func (p reviewsPRSpec) detail() map[string]any {
	var reviews []any
	for _, o := range p.others {
		f := strings.Fields(o)
		typ := "User"
		if strings.HasSuffix(f[0], "[bot]") {
			typ = "Bot"
		}
		reviews = append(reviews, map[string]any{"state": f[1], "submittedAt": f[2], "author": map[string]any{"__typename": typ, "login": f[0]}})
	}
	return map[string]any{"id": p.id(), "additions": 12, "deletions": 3, "changedFiles": 2,
		"commits":       map[string]any{"nodes": []any{map[string]any{"commit": map[string]any{"committedDate": "2026-11-09T10:00:00Z", "statusCheckRollup": rollupOf(p.rollup)}}}},
		"latestReviews": map[string]any{"nodes": textx.OrEmpty(reviews)}}
}

func cmpOr(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

func rollupOf(state string) any {
	if state == "" {
		return nil
	}
	return map[string]any{"state": state}
}

// reviewsPage is a call's answer: the viewer alice, the requests, comments and merged PRs of a first
// call, and a page of the orgs' PRs (nil for none), with what follows it.
type reviewsPage struct {
	requested []reviewsPRSpec
	commented []string
	merged    []reviewsPRSpec
	all       []reviewsPRSpec
	noAll     bool
	total     int
	next      string // the cursor of the next page, "" for the last
	remaining int
}

func (p reviewsPage) json(first bool) string {
	data := map[string]any{"viewer": map[string]any{"login": "alice"},
		"rateLimit": map[string]any{"cost": 1, "remaining": cmpInt(p.remaining, 4900), "resetAt": "2026-11-11T12:00:00Z"}}
	if first {
		var req, com, merged []any
		for _, s := range p.requested {
			req = append(req, s.node())
		}
		for _, s := range p.merged {
			merged = append(merged, s.node())
		}
		for _, u := range p.commented {
			com = append(com, map[string]any{"url": u})
		}
		data["requested"] = map[string]any{"nodes": textx.OrEmpty(req)}
		data["commented"] = map[string]any{"nodes": textx.OrEmpty(com)}
		data["merged"] = map[string]any{"nodes": textx.OrEmpty(merged)}
	}
	if !p.noAll {
		var nodes []any
		for _, s := range p.all {
			nodes = append(nodes, s.node())
		}
		data["all"] = map[string]any{"issueCount": cmpInt(p.total, len(p.all)), "pageInfo": map[string]any{"hasNextPage": p.next != "", "endCursor": p.next},
			"nodes": textx.OrEmpty(nodes)}
	}
	out, _ := json.Marshal(map[string]any{"data": data})
	return string(out)
}

func cmpInt(a, b int) int {
	if a != 0 {
		return a
	}
	return b
}

// reviewsJiraFake plays Jira's JQL for the keys it knows, each issue's Team field as given ("" for
// none), its type (a Story but as types names it) and its parent (parents, a key it knows, told with
// that issue's summary and type), logging each query's keys. A query naming a key it does not know
// fails as Jira refuses one, naming the keys unless anonymous; fail fails every query.
type reviewsJiraFake struct {
	mu        sync.Mutex
	teams     map[string]string // key -> the Team field's JSON, "" for null
	types     map[string]string // key -> its type's name; Story for none
	parents   map[string]string // key -> its parent's key
	calls     [][]string
	anonymous bool
	fail      error
}

var reviewsKeysRe = regexp.MustCompile(`^key in \(([A-Z0-9, -]+)\)$`)

func (f *reviewsJiraFake) jql(_ context.Context, jql, fields string, limit int) ([]byte, error) {
	m := reviewsKeysRe.FindStringSubmatch(jql)
	if m == nil || fields != "summary,status,issuetype,parent,"+reviewsTeamField {
		return nil, fmt.Errorf("the fake takes no query %q for %q", jql, fields)
	}
	keys := strings.Split(m[1], ", ")
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, keys)
	if limit != len(keys) {
		return nil, fmt.Errorf("limit %d for %d keys", limit, len(keys))
	}
	if f.fail != nil {
		return nil, f.fail
	}
	var unknown []string
	var issues []string
	for _, k := range keys {
		team, ok := f.teams[k]
		if !ok {
			unknown = append(unknown, k)
			continue
		}
		parent := "null"
		if pk := f.parents[k]; pk != "" {
			parent = fmt.Sprintf(`{"key":%q,"summary":%q,"issuetype":{"name":%q}}`, pk, pk+" summary", cmpOr(f.types[pk], "Story"))
		}
		issues = append(issues, fmt.Sprintf(`{"key":%q,"summary":"Export invoices as CSV","status":{"name":"In Review"},"issuetype":{"name":%q},"parent":%s,%q:%s}`,
			k, cmpOr(f.types[k], "Story"), parent, reviewsTeamField, cmpOr(team, "null")))
	}
	switch {
	case len(unknown) > 0 && f.anonymous:
		return nil, errors.New("twg jira workitem query: Error in the JQL Query: a value does not exist for field 'key'.")
	case len(unknown) > 0:
		var msgs []string
		for _, k := range unknown {
			msgs = append(msgs, fmt.Sprintf("An issue with key '%s' does not exist for field 'key'.", k))
		}
		return nil, errors.New("twg jira workitem query: " + strings.Join(msgs, "; "))
	}
	return []byte(`{"data":{"issues":[` + strings.Join(issues, ",") + `]}}`), nil
}

func (f *reviewsJiraFake) log() [][]string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := f.calls
	f.calls = nil
	return out
}

func reviewsTeamJSON(id, name string) string { return fmt.Sprintf(`{"id":%q,"name":%q}`, id, name) }

// reviewsEnv is the list of PRs to review fetching through a fake gh and a fake Jira, on a clock of its own,
// your team Platform, the orgs acme's.
type reviewsEnv struct {
	t     *testing.T
	rl    *ReviewListOps
	mux   *http.ServeMux
	clock *testkit.InboxClock
	gh    *testkit.InboxFake
	jira  *reviewsJiraFake
	orgs  []string
	names int // the reads of a team's name

	mu          sync.Mutex
	specs       map[string]reviewsPRSpec // by node ID, as the pages hold them
	detailCalls [][]string               // the IDs of each detail call
	failDetails int                      // detail calls left to fail
}

// run is gh: a detail call is answered from the PRs of the pages, and the searches by the fake.
func (e *reviewsEnv) run(ctx context.Context, argv []string) ([]byte, []byte, error) {
	if !slices.Contains(argv, "query="+reviewsDetailQuery) {
		return e.gh.Run(ctx, argv)
	}
	var ids []string
	for _, a := range argv {
		if id, ok := strings.CutPrefix(a, "ids[]="); ok {
			ids = append(ids, id)
		}
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.detailCalls = append(e.detailCalls, ids)
	if e.failDetails > 0 {
		e.failDetails--
		return []byte("<html>502</html>"), []byte("gh: HTTP 502"), errors.New("exit status 1")
	}
	var nodes []any
	for _, id := range ids {
		if spec, ok := e.specs[id]; ok {
			nodes = append(nodes, spec.detail())
		} else {
			nodes = append(nodes, nil)
		}
	}
	out, _ := json.Marshal(map[string]any{"data": map[string]any{"viewer": map[string]any{"login": "alice"}, "nodes": nodes,
		"rateLimit": map[string]any{"cost": 1, "remaining": 4800, "resetAt": "2026-11-11T12:00:00Z"}}})
	return out, nil, nil
}

func reviewsSetup(t *testing.T) *reviewsEnv {
	t.Helper()
	cfg := &configpkg.Config{Listen: "127.0.0.1:7878", TicketsDir: t.TempDir(), TwgCLI: "twg", JiraFields: &configpkg.JiraFieldsConfig{Team: reviewsTeamField},
		JiraTeam: "ari:cloud:identity::team/" + reviewsPlatform, ReviewOrgs: []string{"acme"}}
	e := &reviewsEnv{t: t, rl: reviewListNewOps(server.ServerWith(cfg)), mux: http.NewServeMux(), clock: &testkit.InboxClock{T: time.Date(2026, 11, 11, 10, 0, 0, 0, time.UTC)},
		gh: &testkit.InboxFake{Answers: map[string]testkit.InboxAnswer{}}, jira: &reviewsJiraFake{teams: map[string]string{}}, orgs: []string{"acme"}}
	e.specs = map[string]reviewsPRSpec{}
	e.rl.now, e.rl.run, e.rl.jql, e.rl.backoff = e.clock.Now, e.run, e.jira.jql, []time.Duration{0, 0}
	e.rl.teamName = func(context.Context, string) (string, error) { e.names++; return "Platform", nil }
	e.mux.HandleFunc("GET /api/prs/reviews", e.rl.handleGet)
	t.Cleanup(func() { reviewsWait(e.rl) })
	return e
}

// answer has gh answer a call: the first, or the page after cursor, of reviewsPageSize PRs, else of
// each size given.
func (e *reviewsEnv) answer(first bool, cursor string, a testkit.InboxAnswer, sizes ...int) {
	e.gh.Mu.Lock()
	defer e.gh.Mu.Unlock()
	if len(sizes) == 0 {
		sizes = []int{reviewsPageSize}
	}
	for _, size := range sizes {
		e.gh.Answers[strings.Join(reviewsArgs(reviewsSearches(e.orgs, e.clock.Now()), first, cursor, size), "\x00")] = a
	}
}

func (e *reviewsEnv) page(first bool, cursor string, p reviewsPage) {
	e.mu.Lock()
	for _, spec := range slices.Concat(p.requested, p.all, p.merged) {
		e.specs[spec.id()] = spec
	}
	e.mu.Unlock()
	e.answer(first, cursor, testkit.InboxAnswer{Stdout: p.json(first)})
}

func (e *reviewsEnv) get(query string) ReviewsPayload {
	e.t.Helper()
	rec := testkit.Call(e.t, e.mux, "GET", "/api/prs/reviews"+query, nil)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("GET /api/prs/reviews%s: %d %s", query, rec.Code, rec.Body)
	}
	return testkit.Decode[ReviewsPayload](e.t, rec)
}

// fetched is the answer once the fetch a request started ended.
func (e *reviewsEnv) fetched(query string) ReviewsPayload {
	e.t.Helper()
	e.get(query)
	reviewsWait(e.rl)
	return e.get("")
}

func reviewsWait(rl *ReviewListOps) {
	rl.mu.Lock()
	f := rl.running
	rl.mu.Unlock()
	if f != nil {
		<-f.Done
	}
}

func reviewsByURL(t *testing.T, p ReviewsPayload) map[string]ReviewsPR {
	t.Helper()
	out := map[string]ReviewsPR{}
	for _, pr := range p.PRs {
		if _, ok := out[pr.URL]; ok {
			t.Errorf("%s listed twice", pr.URL)
		}
		out[pr.URL] = pr
	}
	return out
}

// Every branch of the section rule: yours; approved by you, or reviewed and waiting on its author,
// while nothing was pushed nor asked again since; asking for your review; your team's; another's. A
// draft keeps its section.
func TestReviewsSections(t *testing.T) {
	e := reviewsSetup(t)
	e.jira.teams = map[string]string{"PROJ-1001": reviewsTeamJSON(reviewsPlatform, "Platform"), "PROJ-1002": reviewsTeamJSON(reviewsReports, "Reports"),
		"PROJ-1003": ""}
	pr := func(n int, key string, s reviewsPRSpec) reviewsPRSpec {
		s.repo, s.n, s.title = "acme/api", n, key+" Export invoices as CSV"
		return s
	}
	cases := []struct {
		spec    reviewsPRSpec
		section string
	}{
		{pr(1, "PROJ-1001", reviewsPRSpec{author: "alice"}), reviewsMine},
		{pr(2, "PROJ-1001", reviewsPRSpec{review: "APPROVED"}), reviewsApproved},
		{pr(3, "PROJ-1002", reviewsPRSpec{review: "APPROVED", requested: true}), reviewsApproved},
		{pr(4, "PROJ-1001", reviewsPRSpec{review: "COMMENTED"}), reviewsWaiting},
		{pr(5, "PROJ-1002", reviewsPRSpec{review: "CHANGES_REQUESTED"}), reviewsWaiting},
		{pr(6, "PROJ-1001", reviewsPRSpec{review: "APPROVED", reviewOn: reviewsOldHead, requested: true}), reviewsNeeds},
		{pr(7, "PROJ-1002", reviewsPRSpec{requested: true}), reviewsNeeds},
		{pr(8, "PROJ-1001", reviewsPRSpec{review: "COMMENTED", reviewAt: "2026-11-08T10:00:00Z", requested: true, askedAt: "2026-11-09T10:00:00Z"}), reviewsNeeds},
		{pr(9, "PROJ-1001", reviewsPRSpec{}), reviewsTeam},
		{pr(10, "PROJ-1001", reviewsPRSpec{review: "COMMENTED", reviewOn: reviewsOldHead}), reviewsTeam},
		{pr(11, "PROJ-1001", reviewsPRSpec{draft: true}), reviewsTeam},
		{pr(12, "PROJ-1002", reviewsPRSpec{}), reviewsOther},
		{pr(13, "PROJ-1003", reviewsPRSpec{}), reviewsOther},
		{pr(14, "", reviewsPRSpec{}), reviewsOther},
		{pr(15, "PROJ-1001", reviewsPRSpec{review: "DISMISSED"}), reviewsTeam},
		{pr(16, "PROJ-1001", reviewsPRSpec{review: "COMMENTED", requested: true, askedAt: "2026-11-07T10:00:00Z"}), reviewsWaiting},
	}
	var requested, all []reviewsPRSpec
	for _, c := range cases {
		if c.spec.requested {
			requested = append(requested, c.spec)
		}
		all = append(all, c.spec)
	}
	e.page(true, "", reviewsPage{requested: requested, all: all, commented: []string{cases[8].spec.url()}})
	got := e.fetched("")
	rows := reviewsByURL(t, got)
	if len(rows) != len(cases) {
		t.Fatalf("%d PRs, want %d: %+v", len(rows), len(cases), got.PRs)
	}
	for _, c := range cases {
		if row := rows[c.spec.url()]; row.Section != c.section {
			t.Errorf("#%d: section %q, want %q (%+v)", c.spec.n, row.Section, c.section, row)
		}
	}
	if r := rows[cases[10].spec.url()]; !r.Draft {
		t.Errorf("a draft says draft: false")
	}
	if r := rows[cases[7].spec.url()]; !r.ReRequested || !r.Requested || r.MyReview != "COMMENTED" || r.PushedSinceMyReview {
		t.Errorf("re-requested row: %+v", r)
	}
	if r := rows[cases[5].spec.url()]; !r.PushedSinceMyReview || r.MyReviewAt != "2026-11-08T10:00:00Z" {
		t.Errorf("pushed since my review: %+v", r)
	}
	if r, on := rows[cases[5].spec.url()], rows[cases[7].spec.url()]; r.MyReviewHead == "" || r.MyReviewHead == reviewsHead || on.MyReviewHead != reviewsHead {
		t.Errorf("the commit my review was of: pushed since %q, not pushed since %q", r.MyReviewHead, on.MyReviewHead)
	}
	if r := rows[cases[8].spec.url()]; !r.Participating || rows[cases[11].spec.url()].Participating || !rows[cases[3].spec.url()].Participating {
		t.Errorf("participating: commented %v, untouched %v, reviewed %v", r.Participating, rows[cases[11].spec.url()].Participating, rows[cases[3].spec.url()].Participating)
	}
	if r := rows[cases[14].spec.url()]; r.MyReview != "" || r.MyReviewAt != "" {
		t.Errorf("a dismissed review is none: %+v", r)
	}
	if !got.Jira || got.JiraError != "" || got.Me != "alice" || got.Error != "" || got.Stale || got.More != "" {
		t.Errorf("answer: jira %v %q, me %q, error %q, stale %v, more %q", got.Jira, got.JiraError, got.Me, got.Error, got.Stale, got.More)
	}
	if want := (&reviewsTeamRef{ID: reviewsPlatform, Name: "Platform"}); !reflect.DeepEqual(got.MyTeam, want) {
		t.Errorf("myTeam %+v, want %+v", got.MyTeam, want)
	}
	wantTeams := []reviewsTeamCount{{reviewsPlatform, "Platform", 10}, {reviewsReports, "Reports", 4}, {"", "No team", 2}}
	if !reflect.DeepEqual(got.Teams, wantTeams) {
		t.Errorf("teams %+v, want %+v", got.Teams, wantTeams)
	}
	if e.names != 0 {
		t.Errorf("read your team's name %d times, which a PR named", e.names)
	}
}

// A row carries its PR's fields as the view shows them, its ticket from its title, else its branch.
func TestReviewsRowFields(t *testing.T) {
	e := reviewsSetup(t)
	e.jira.teams = map[string]string{"PROJ-1001": reviewsTeamJSON(reviewsPlatform, "Platform"), "PROJ-1002": ""}
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{
		{repo: "acme/api", n: 175, title: "PROJ-1001 Export invoices as CSV", branch: "bob/PROJ-1009-x", rollup: "SUCCESS", others: []string{
			"dave CHANGES_REQUESTED 2026-11-07T10:00:00Z", "alice APPROVED 2026-11-05T10:00:00Z", "bob COMMENTED 2026-11-05T11:00:00Z",
			"carol APPROVED 2026-11-06T10:00:00Z", "erin PENDING 2026-11-06T11:00:00Z", "lint[bot] COMMENTED 2026-11-04T10:00:00Z"}},
		{repo: "acme/web", n: 7, title: "Show totals on the reports page", branch: "carol/PROJ-1002-totals", rollup: "FAILURE", author: "dependabot[bot]"},
		{repo: "acme/web", n: 8, title: "Tidy", rollup: "PENDING"},
	}})
	got := e.fetched("")
	want := []ReviewsPR{
		{URL: "https://github.com/acme/api/pull/175", Repo: "acme/api", Number: 175, Title: "PROJ-1001 Export invoices as CSV", Author: "bob",
			Created: "2026-11-01T10:00:00Z", Updated: "2026-11-10T10:00:00Z", Additions: 12, Deletions: 3, Files: 2, Head: "bob/PROJ-1009-x", Base: "main",
			CI: "pass", Decision: "REVIEW_REQUIRED", Labels: []string{"high"}, Key: "PROJ-1001", Ticket: &reviewsTicket{Summary: "Export invoices as CSV", Status: "In Review", Type: "Story"},
			Team: reviewsTeamRef{ID: reviewsPlatform, Name: "Platform"}, TeamBy: reviewsByTicket, Section: reviewsTeam, Reviews: []reviewsBy{
				{Login: "lint[bot]", Bot: true, State: "COMMENTED", At: "2026-11-04T10:00:00Z"}, {Login: "carol", State: "APPROVED", At: "2026-11-06T10:00:00Z"},
				{Login: "dave", State: "CHANGES_REQUESTED", At: "2026-11-07T10:00:00Z"}}},
		{URL: "https://github.com/acme/web/pull/7", Repo: "acme/web", Number: 7, Title: "Show totals on the reports page", Author: "dependabot[bot]", AuthorBot: true,
			Created: "2026-11-01T10:00:00Z", Updated: "2026-11-10T10:00:00Z", Additions: 12, Deletions: 3, Files: 2, Head: "carol/PROJ-1002-totals", Base: "main",
			CI: "fail", Decision: "REVIEW_REQUIRED", Labels: []string{"high"}, Key: "PROJ-1002", Ticket: &reviewsTicket{Summary: "Export invoices as CSV", Status: "In Review", Type: "Story"},
			Section: reviewsOther, Reviews: []reviewsBy{}},
		{URL: "https://github.com/acme/web/pull/8", Repo: "acme/web", Number: 8, Title: "Tidy", Author: "bob",
			Created: "2026-11-01T10:00:00Z", Updated: "2026-11-10T10:00:00Z", Additions: 12, Deletions: 3, Files: 2, Head: "feature", Base: "main",
			CI: "pending", Decision: "REVIEW_REQUIRED", Labels: []string{"high"}, Section: reviewsOther, Reviews: []reviewsBy{}},
	}
	if !reflect.DeepEqual(got.PRs, want) {
		t.Errorf("rows\n%+v\nwant\n%+v", got.PRs, want)
	}
	if calls := e.jira.log(); !reflect.DeepEqual(calls, [][]string{{"PROJ-1001", "PROJ-1002"}}) {
		t.Errorf("Jira queries %q", calls)
	}
}

// The section rule alone, for the branches a fetch never makes: no team of yours set.
func TestReviewsSectionWithoutYourTeam(t *testing.T) {
	for _, c := range []struct {
		pr     ReviewsPR
		myTeam string
		want   string
	}{
		{ReviewsPR{Team: reviewsTeamRef{}}, "", reviewsOther},
		{ReviewsPR{Team: reviewsTeamRef{ID: reviewsPlatform}}, "", reviewsOther},
		{ReviewsPR{Team: reviewsTeamRef{}}, reviewsPlatform, reviewsOther},
		{ReviewsPR{Mine: true, Requested: true, MyReview: "APPROVED"}, "", reviewsMine},
		{ReviewsPR{MyReview: "APPROVED", ReRequested: true, Requested: true}, "", reviewsNeeds},
	} {
		if got := reviewsSection(c.pr, c.myTeam); got != c.want {
			t.Errorf("%+v with team %q: %q, want %q", c.pr, c.myTeam, got, c.want)
		}
	}
}

// A PR found by both searches is listed once, with the request's fields; one asking for your review
// outside the orgs is listed too.
func TestReviewsMergesTheSearches(t *testing.T) {
	e := reviewsSetup(t)
	inOrg := reviewsPRSpec{repo: "acme/api", n: 1, title: "PROJ-1001 x", requested: true, review: "COMMENTED", askedAt: "2026-11-09T10:00:00Z"}
	plain := inOrg
	plain.askedAt = ""
	outside := reviewsPRSpec{repo: "elsewhere/lib", n: 2, title: "y", requested: true}
	e.jira.teams = map[string]string{"PROJ-1001": ""}
	e.page(true, "", reviewsPage{requested: []reviewsPRSpec{inOrg, outside}, all: []reviewsPRSpec{plain}})
	rows := reviewsByURL(t, e.fetched(""))
	if len(rows) != 2 || !rows[inOrg.url()].ReRequested || rows[outside.url()].Section != reviewsNeeds {
		t.Errorf("rows %+v", rows)
	}
}

// The first call declares only the variables it uses and searches the orgs, the requests, the
// comments and the PRs of others you reviewed merged since the day two weeks back in UTC; the
// searches go as typed fields. Without orgs it searches no PRs but those, never all of GitHub's.
// Nothing writes.
func TestReviewsCalls(t *testing.T) {
	s := reviewsSearches([]string{"acme", "acme-labs"}, time.Date(2026, 11, 11, 23, 30, 0, 0, time.FixedZone("UTC-5", -5*3600)))
	if s.all != "is:pr is:open archived:false org:acme org:acme-labs sort:updated-desc" ||
		s.requested != "is:pr is:open archived:false review-requested:@me sort:updated-desc" ||
		s.commented != "is:pr is:open archived:false commenter:@me sort:updated-desc" ||
		s.merged != "is:pr is:merged reviewed-by:@me -author:@me merged:>=2026-10-29 sort:updated-desc" {
		t.Errorf("searches %+v", s)
	}
	first := reviewsArgs(s, true, "", 50)
	if !slices.Equal(first[:6], []string{"gh", "api", "graphql", "-H", reviewsNextIDs, "-f"}) || !slices.Contains(first, "requested="+s.requested) ||
		!slices.Contains(first, "merged="+s.merged) ||
		!slices.Contains(first, "all="+s.all) || !slices.Contains(first, "size=50") || slices.ContainsFunc(first, func(a string) bool { return strings.HasPrefix(a, "after=") }) {
		t.Errorf("first call %q", first)
	}
	more := reviewsArgs(s, false, "Y3Vyc29y", 50)
	if !slices.Contains(more, "after=Y3Vyc29y") || slices.ContainsFunc(more, func(a string) bool { return strings.HasPrefix(a, "requested=") || strings.HasPrefix(a, "merged=") }) {
		t.Errorf("next page %q", more)
	}
	for _, c := range []struct {
		first, all bool
		vars       []string
	}{
		{true, true, []string{"requested", "commented", "merged", "all", "size", "after"}},
		{false, true, []string{"all", "size", "after"}},
		{true, false, []string{"requested", "commented", "merged"}},
	} {
		q := reviewsQuery(c.first, c.all)
		declared := regexp.MustCompile(`\$([a-z]+):`).FindAllStringSubmatch(q, -1)
		var names []string
		for _, d := range declared {
			names = append(names, d[1])
			if strings.Count(q, "$"+d[1]) < 2 {
				t.Errorf("query(%v, %v) declares $%s and does not use it", c.first, c.all, d[1])
			}
		}
		if !slices.Equal(names, c.vars) || strings.Contains(q, "mutation") {
			t.Errorf("query(%v, %v) declares %q, want %q", c.first, c.all, names, c.vars)
		}
	}
	if none := reviewsSearches(nil, time.Now()); none.all != "" || slices.ContainsFunc(reviewsArgs(none, true, "", reviewsPageSize), func(a string) bool { return strings.HasPrefix(a, "all=") }) {
		t.Errorf("without orgs: %+v", none)
	}

	e := reviewsSetup(t)
	e.rl.S.Cfg.ReviewOrgs, e.orgs = nil, nil
	e.page(true, "", reviewsPage{noAll: true, requested: []reviewsPRSpec{{repo: "acme/api", n: 3, title: "z", requested: true}}})
	if got := e.fetched(""); len(got.PRs) != 1 || got.Error != "" || len(got.Orgs) != 0 {
		t.Errorf("without orgs: %+v", got)
	}
}

// The orgs are review_orgs, else those of the ledger's PRs.
func TestReviewsOrgs(t *testing.T) {
	e := reviewsSetup(t)
	if got := e.rl.orgs(); !slices.Equal(got, []string{"acme"}) {
		t.Errorf("with review_orgs: %q", got)
	}
	e.rl.S.Cfg.ReviewOrgs = nil
	testkit.WriteFile(t, filepath.Join(e.rl.S.Cfg.TicketsDir, "PROJ-123.json"),
		`{"key":"PROJ-123","repos":{"api":{"pr":"https://github.com/acme/api/pull/12"},"lib":{"pr":"https://github.com/acme-labs/lib/pull/3"},"web":{"pr":"https://github.com/acme/web/pull/7"}}}`)
	if got := e.rl.orgs(); !slices.Equal(got, []string{"acme", "acme-labs"}) {
		t.Errorf("from the ledger: %q", got)
	}
}

// A fetch pages through the orgs' PRs while GitHub has more, reviewsMaxPages pages at most, and links
// the search on GitHub when it found more than it read.
func TestReviewsPages(t *testing.T) {
	e := reviewsSetup(t)
	spec := func(n int) reviewsPRSpec { return reviewsPRSpec{repo: "acme/api", n: n, title: "t"} }
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{spec(1)}, total: 99, next: "c1"})
	for i := 1; i < reviewsMaxPages+1; i++ {
		e.page(false, fmt.Sprintf("c%d", i), reviewsPage{all: []reviewsPRSpec{spec(i + 1)}, total: 99, next: fmt.Sprintf("c%d", i+1)})
	}
	got := e.fetched("")
	if len(got.PRs) != reviewsMaxPages || e.gh.Count() != reviewsMaxPages || !strings.HasPrefix(got.More, github.InboxPullsURL) {
		t.Errorf("%d PRs in %d calls, more %q", len(got.PRs), e.gh.Count(), got.More)
	}

	e = reviewsSetup(t)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{spec(1)}, total: 2, next: "c1"})
	e.page(false, "c1", reviewsPage{all: []reviewsPRSpec{spec(2)}, total: 2})
	if got := e.fetched(""); len(got.PRs) != 2 || e.gh.Count() != 2 || got.More != "" {
		t.Errorf("%d PRs in %d calls, more %q", len(got.PRs), e.gh.Count(), got.More)
	}

	e = reviewsSetup(t)
	e.answer(true, "", testkit.InboxAnswer{Stderr: "gh: HTTP 502: Bad Gateway", Err: errors.New("exit status 1")}, 100, 50, 25)
	if got := e.fetched(""); len(got.PRs) != 0 || got.Error != "gh: HTTP 502: Bad Gateway" || got.Partial || !got.Stale || e.gh.Count() != 3 {
		t.Errorf("a first page that fails thrice fails the fetch: %d calls, %+v", e.gh.Count(), got)
	}

	e = reviewsSetup(t)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{spec(1)}, total: 2, next: "c1", remaining: 100})
	if got := e.fetched(""); len(got.PRs) != 1 || e.gh.Count() != 1 || !got.Rate.Low {
		t.Errorf("with GitHub's budget low it reads no more pages: %d PRs in %d calls, rate %+v", len(got.PRs), e.gh.Count(), got.Rate)
	}
}

// A page GitHub fails for a while is asked again, half as big, and so are the pages after it.
func TestReviewsPageRetries(t *testing.T) {
	spec := func(n int) reviewsPRSpec { return reviewsPRSpec{repo: "acme/api", n: n, title: "t"} }
	e := reviewsSetup(t)
	e.answer(true, "", testkit.InboxAnswer{Stdout: `{"errors":[{"message":"Something went wrong while executing your query. This may be the result of a timeout."}]}`, Err: errors.New("exit status 1")})
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{spec(1)}, total: 2, next: "c1"})
	e.answer(true, "", testkit.InboxAnswer{Stdout: reviewsPage{all: []reviewsPRSpec{spec(1)}, total: 2, next: "c1"}.json(true)}, 50)
	e.answer(true, "", testkit.InboxAnswer{Stdout: `{"errors":[{"message":"Something went wrong while executing your query. This may be the result of a timeout."}]}`, Err: errors.New("exit status 1")}, 100)
	e.page(false, "c1", reviewsPage{all: []reviewsPRSpec{spec(2)}, total: 2})
	e.answer(false, "c1", testkit.InboxAnswer{Stdout: reviewsPage{all: []reviewsPRSpec{spec(2)}, total: 2}.json(false)}, 50)
	e.answer(false, "c1", testkit.InboxAnswer{Stderr: "unknown", Err: errors.New("exit status 1")}, 100)
	if got := e.fetched(""); len(got.PRs) != 2 || got.Error != "" || got.Partial || e.gh.Count() != 3 {
		t.Errorf("the page asked again at 50, the next one at 50 too: %d calls, %+v", e.gh.Count(), got)
	}

	e = reviewsSetup(t)
	e.answer(true, "", testkit.InboxAnswer{Stderr: "gh: HTTP 401", Err: errors.New("exit status 1")})
	if got := e.fetched(""); e.gh.Count() != 1 || got.Error == "" {
		t.Errorf("a failure that does not pass is not tried again: %d calls, %q", e.gh.Count(), got.Error)
	}
}

// Past the first page, a page GitHub fails keeps what the fetch read and, of the PRs past it, the
// last answer's updated no later than the last PR read; the answer is partial and fetched again soon.
func TestReviewsPartialPages(t *testing.T) {
	spec := func(n int, updated string) reviewsPRSpec {
		return reviewsPRSpec{repo: "acme/api", n: n, title: "t", updated: updated, rollup: "SUCCESS"}
	}
	e := reviewsSetup(t)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{spec(1, "2026-11-10T12:00:00Z"), spec(2, "2026-11-09T00:00:00Z"), spec(3, "2026-11-11T09:00:00Z")}})
	if got := e.fetched(""); len(got.PRs) != 3 || got.Error != "" {
		t.Fatalf("first fetch: %+v", got)
	}
	e.clock.Advance(reviewsTTL + time.Minute)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{spec(1, "2026-11-11T09:30:00Z"), spec(4, "2026-11-10T00:00:00Z")}, total: 9, next: "c1"})
	e.answer(false, "c1", testkit.InboxAnswer{Stderr: "gh: HTTP 502: Bad Gateway", Err: errors.New("exit status 1")}, 100, 50, 25)
	got := e.fetched("")
	var urls []string
	for _, pr := range got.PRs {
		urls = append(urls, pr.URL)
	}
	slices.Sort(urls)
	want := []string{spec(1, "").url(), spec(2, "").url(), spec(4, "").url()}
	if !slices.Equal(urls, want) || !got.Partial || !got.Stale || !strings.Contains(got.Error, "page 2") || !strings.Contains(got.Error, "HTTP 502") {
		t.Errorf("PR 2 (updated before the cut) carried, PR 3 (after it, so read were it open) dropped: %q, partial %v, error %q", urls, got.Partial, got.Error)
	}
	if again := e.get(""); !again.Partial || again.Fetched != got.Fetched {
		t.Errorf("the partial answer is the one served: %+v", again)
	}
	e.clock.Advance(reviewsErrTTL + time.Second)
	e.page(false, "c1", reviewsPage{all: []reviewsPRSpec{spec(5, "2026-11-01T00:00:00Z")}, total: 3})
	if got := e.fetched(""); got.Partial || got.Error != "" || len(got.PRs) != 3 {
		t.Errorf("fetched again after reviewsErrTTL, whole: %+v", got)
	}
}

// A PR's size and checks are read after the search, by node ID, reviewsDetailBatch PRs a call; a
// call GitHub fails for a while is made again, then in halves; a half that fails still leaves its
// PRs on the list, with the size, checks and reviews the last answer had of them.
func TestReviewsDetails(t *testing.T) {
	spec := func(n int) reviewsPRSpec { return reviewsPRSpec{repo: "acme/api", n: n, title: "t", rollup: "SUCCESS"} }
	e := reviewsSetup(t)
	var many []reviewsPRSpec
	for n := range reviewsDetailBatch + 5 {
		many = append(many, spec(n+1))
	}
	e.page(true, "", reviewsPage{all: many})
	got := e.fetched("")
	var sizes []int
	for _, ids := range e.detailCalls {
		sizes = append(sizes, len(ids))
	}
	slices.Sort(sizes)
	if !slices.Equal(sizes, []int{5, reviewsDetailBatch}) || len(got.PRs) != len(many) {
		t.Errorf("detail calls of %v PRs, %d rows", sizes, len(got.PRs))
	}
	for _, pr := range got.PRs {
		if pr.Additions != 12 || pr.Deletions != 3 || pr.Files != 2 || pr.CI != reviewsCIPass {
			t.Errorf("%s: %+v", pr.URL, pr)
		}
	}

	three := []reviewsPRSpec{spec(1), spec(2), spec(3)}
	ids := func(specs ...reviewsPRSpec) []string {
		var out []string
		for _, s := range specs {
			out = append(out, s.id())
		}
		return out
	}
	e = reviewsSetup(t)
	e.failDetails = 1
	e.page(true, "", reviewsPage{all: three})
	got = e.fetched("")
	if want := [][]string{ids(three...), ids(three...)}; !reflect.DeepEqual(e.detailCalls, want) || got.Error != "" || got.PRs[2].Files != 2 {
		t.Errorf("a failed call is made again: %q, error %q", e.detailCalls, got.Error)
	}

	e = reviewsSetup(t)
	e.failDetails = 1 + reviewsRetries
	e.page(true, "", reviewsPage{all: three})
	got = e.fetched("")
	if want := [][]string{ids(three...), ids(three...), ids(three...), ids(spec(1), spec(2)), ids(spec(3))}; !reflect.DeepEqual(e.detailCalls, want) || got.Error != "" || got.PRs[2].Files != 2 {
		t.Errorf("a call that keeps failing is tried in halves: %q, error %q", e.detailCalls, got.Error)
	}

	e = reviewsSetup(t)
	e.page(true, "", reviewsPage{all: three})
	if got := e.fetched(""); got.Error != "" || got.PRs[0].CI != reviewsCIPass {
		t.Fatalf("first fetch: %+v", got)
	}
	e.clock.Advance(reviewsTTL + time.Minute)
	e.mu.Lock()
	e.detailCalls = nil
	e.mu.Unlock()
	e.failDetails = 2 * (1 + reviewsRetries)
	got = e.fetched("")
	if len(got.PRs) != 3 || !got.Partial || !strings.Contains(got.Error, "2 PRs (gh: HTTP 502)") {
		t.Errorf("a half that fails leaves its PRs: %d rows, partial %v, error %q", len(got.PRs), got.Partial, got.Error)
	}
	for _, pr := range got.PRs {
		if pr.Files != 2 || pr.CI != reviewsCIPass {
			t.Errorf("%s keeps its details: %+v", pr.URL, pr)
		}
	}
}

// Keys go to Jira in batches; a query Jira refuses for keys it does not know is read again without
// the keys it names, or, naming none, in halves down to single keys. A key Jira has no issue for is
// of no team, and kept so.
func TestReviewsJiraFallsBack(t *testing.T) {
	keys := []string{"PROJ-1001", "PROJ-1002", "PROJ-1003", "PROJ-1004"}
	known := map[string]string{"PROJ-1001": reviewsTeamJSON(reviewsPlatform, "Platform"), "PROJ-1002": "", "PROJ-1004": reviewsTeamJSON(reviewsReports, "Reports")}
	for _, c := range []struct {
		name      string
		anonymous bool
		calls     [][]string
	}{
		{"named", false, [][]string{keys, {"PROJ-1001", "PROJ-1002", "PROJ-1004"}}},
		{"halved", true, [][]string{keys, {"PROJ-1001", "PROJ-1002"}, {"PROJ-1003", "PROJ-1004"}, {"PROJ-1003"}, {"PROJ-1004"}}},
	} {
		e := reviewsSetup(t)
		e.jira.teams, e.jira.anonymous = known, c.anonymous
		issues, err := e.rl.readIssues(context.Background(), keys)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if calls := e.jira.log(); !reflect.DeepEqual(calls, c.calls) {
			t.Errorf("%s: queries %q, want %q", c.name, calls, c.calls)
		}
		if is := issues["PROJ-1001"]; !is.found || is.team != (reviewsTeamRef{ID: reviewsPlatform, Name: "Platform"}) {
			t.Errorf("%s: PROJ-1001 %+v", c.name, is)
		}
		if is := issues["PROJ-1002"]; !is.found || is.team != (reviewsTeamRef{}) || is.ticket.Status != "In Review" {
			t.Errorf("%s: PROJ-1002 %+v", c.name, is)
		}
		if is, ok := issues["PROJ-1003"]; !ok || is.found {
			t.Errorf("%s: PROJ-1003 %+v, %v", c.name, is, ok)
		}
		if is := issues["PROJ-1004"]; is.team.ID != reviewsReports {
			t.Errorf("%s: PROJ-1004 %+v", c.name, is)
		}
		if _, err := e.rl.readIssues(context.Background(), keys); err != nil || len(e.jira.log()) != 0 {
			t.Errorf("%s: read again within the hour: %v", c.name, err)
		}
	}
}

// More keys than a batch go in several queries.
func TestReviewsJiraBatches(t *testing.T) {
	e := reviewsSetup(t)
	var keys []string
	for i := range reviewsJiraBatch + 3 {
		key := fmt.Sprintf("PROJ-%d", 2000+i)
		keys = append(keys, key)
		e.jira.teams[key] = ""
	}
	if _, err := e.rl.readIssues(context.Background(), keys); err != nil {
		t.Fatal(err)
	}
	if calls := e.jira.log(); len(calls) != 2 || len(calls[0]) != reviewsJiraBatch || len(calls[1]) != 3 {
		t.Errorf("queries of %d keys: %d", len(keys), len(calls))
	}
}

// What Jira said of a key is kept an hour, a miss too; then read again. A query that fails for
// another reason stops the reads and is answered as jiraError, the keys keeping what was read of them
// last.
func TestReviewsJiraKeepsTeams(t *testing.T) {
	e := reviewsSetup(t)
	e.jira.teams = map[string]string{"PROJ-1001": reviewsTeamJSON(reviewsPlatform, "Platform")}
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{{repo: "acme/api", n: 1, title: "PROJ-1001 a"}, {repo: "acme/api", n: 2, title: "PROJ-1005 b"}}})
	got := e.fetched("")
	if calls := e.jira.log(); !reflect.DeepEqual(calls, [][]string{{"PROJ-1001", "PROJ-1005"}, {"PROJ-1001"}}) {
		t.Errorf("first fetch's queries %q", calls)
	}
	if rows := reviewsByURL(t, got); rows["https://github.com/acme/api/pull/1"].Section != reviewsTeam || rows["https://github.com/acme/api/pull/2"].Ticket != nil {
		t.Errorf("rows %+v", got.PRs)
	}

	e.clock.Advance(reviewsTTL + time.Second)
	got = e.fetched("")
	if calls := e.jira.log(); len(calls) != 0 {
		t.Errorf("within the hour, queries %q", calls)
	}

	e.clock.Advance(reviewsTeamTTL)
	e.jira.fail = errors.New("twg jira workitem query: the token expired")
	got = e.fetched("")
	if calls := e.jira.log(); !reflect.DeepEqual(calls, [][]string{{"PROJ-1001", "PROJ-1005"}}) {
		t.Errorf("after the hour, queries %q", calls)
	}
	if !strings.Contains(got.JiraError, "the token expired") || got.Error != "" {
		t.Errorf("jiraError %q, error %q", got.JiraError, got.Error)
	}
	if rows := reviewsByURL(t, got); rows["https://github.com/acme/api/pull/1"].Team.ID != reviewsPlatform {
		t.Errorf("a team read before is kept: %+v", got.PRs)
	}
}

// Without Jira, or without a Team field, no team is read: every PR is of no team, and the answer says
// jira: false with no team of yours.
func TestReviewsWithoutJira(t *testing.T) {
	for name, off := range map[string]func(c *configpkg.Config){
		"no twg":        func(c *configpkg.Config) { c.TwgCLI = "" },
		"no team field": func(c *configpkg.Config) { c.JiraFields = &configpkg.JiraFieldsConfig{} },
	} {
		e := reviewsSetup(t)
		off(e.rl.S.Cfg)
		e.page(true, "", reviewsPage{all: []reviewsPRSpec{{repo: "acme/api", n: 1, title: "PROJ-1001 a"}, {repo: "acme/api", n: 2, title: "b", requested: true}}})
		got := e.fetched("")
		want := []reviewsTeamCount{{"", "No team", 2}}
		if got.Jira || got.MyTeam != nil || !reflect.DeepEqual(got.Teams, want) || len(e.jira.log()) != 0 {
			t.Errorf("%s: jira %v, myTeam %+v, teams %+v", name, got.Jira, got.MyTeam, got.Teams)
		}
		if rows := reviewsByURL(t, got); rows["https://github.com/acme/api/pull/1"].Section != reviewsOther || rows["https://github.com/acme/api/pull/2"].Section != reviewsNeeds {
			t.Errorf("%s: rows %+v", name, got.PRs)
		}
	}
}

// Your team is jira_team's, named after a PR's Team field when one is of it, else as Jira names it,
// else "Your team"; listed first even without a PR. No jira_team, no team of yours.
func TestReviewsYourTeam(t *testing.T) {
	e := reviewsSetup(t)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{{repo: "acme/api", n: 1, title: "t"}}})
	got := e.fetched("")
	want := []reviewsTeamCount{{reviewsPlatform, "Platform", 0}, {"", "No team", 1}}
	if !reflect.DeepEqual(got.Teams, want) || got.MyTeam == nil || got.MyTeam.Name != "Platform" || e.names != 1 {
		t.Errorf("teams %+v, myTeam %+v, names read %d", got.Teams, got.MyTeam, e.names)
	}
	e.rl.teamName = func(context.Context, string) (string, error) { return "", errors.New("no such team") }
	e.clock.Advance(reviewsTTL)
	if got = e.fetched(""); got.MyTeam == nil || got.MyTeam.Name != reviewsYourTeam {
		t.Errorf("unnamed: %+v", got.MyTeam)
	}
	e.rl.S.Cfg.JiraTeam = ""
	e.clock.Advance(reviewsTTL)
	if got = e.fetched(""); got.MyTeam != nil || len(got.Teams) != 1 {
		t.Errorf("no jira_team: %+v, %+v", got.MyTeam, got.Teams)
	}
}

// A Team field is an object with the team's id and its name or title, or its bare ID; an ARI's prefix
// is dropped, and the ID compared in lower case.
func TestReviewsTeamOf(t *testing.T) {
	for raw, want := range map[string]reviewsTeamRef{
		`{"id":"` + reviewsPlatform + `","name":"Platform","title":"Old"}`:                         {reviewsPlatform, "Platform"},
		`{"id":"` + reviewsPlatform + `","title":"Platform"}`:                                      {reviewsPlatform, "Platform"},
		`{"id":"ari:cloud:identity::team/00000000-0000-4000-8000-00000000000A","displayName":"X"}`: {"00000000-0000-4000-8000-00000000000a", "X"},
		`"` + reviewsPlatform + `"`:                                                                {reviewsPlatform, ""},
		`null`:                                                                                     {},
		`{"name":"no id"}`:                                                                         {},
		`[1]`:                                                                                      {},
	} {
		if got := reviewsTeamOf(json.RawMessage(raw)); got != want {
			t.Errorf("%s: %+v, want %+v", raw, got, want)
		}
	}
}

// An answer is served from what is kept within reviewsTTL; then a request starts a fetch in the
// background and answers the kept rows, stale.
func TestReviewsKeepsAnAnswerForItsTTL(t *testing.T) {
	e := reviewsSetup(t)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{{repo: "acme/api", n: 1, title: "t"}}})
	e.fetched("")
	e.clock.Advance(reviewsTTL - time.Second)
	if got := e.get(""); len(got.PRs) != 1 || got.Stale || got.Refreshing || e.gh.Count() != 1 {
		t.Errorf("within the TTL: stale %v, refreshing %v, %d calls", got.Stale, got.Refreshing, e.gh.Count())
	}
	e.clock.Advance(2 * time.Second)
	e.gh.Gate = make(chan struct{})
	got := e.get("")
	if len(got.PRs) != 1 || !got.Stale || !got.Refreshing {
		t.Errorf("past the TTL: %d PRs, stale %v, refreshing %v", len(got.PRs), got.Stale, got.Refreshing)
	}
	close(e.gh.Gate)
	reviewsWait(e.rl)
	if got := e.get(""); got.Stale || got.Refreshing || e.gh.Count() != 2 {
		t.Errorf("after the refetch: stale %v, %d calls", got.Stale, e.gh.Count())
	}
}

// ?fresh=1 fetches again and waits for it, but not again within reviewsFreshGap.
func TestReviewsFresh(t *testing.T) {
	e := reviewsSetup(t)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{{repo: "acme/api", n: 1, title: "t"}}})
	e.fetched("")
	e.clock.Advance(reviewsFreshGap + time.Second)
	if e.get("?fresh=1"); e.gh.Count() != 2 {
		t.Errorf("fresh: %d calls", e.gh.Count())
	}
	if e.get("?fresh=1"); e.gh.Count() != 2 {
		t.Errorf("fresh within the gap: %d calls", e.gh.Count())
	}
	if rec := testkit.Call(t, e.mux, "GET", "/api/prs/reviews?fresh=maybe", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad fresh: %d", rec.Code)
	}
}

// A failed fetch keeps the last good rows beside its error, stale, and is tried again after
// reviewsErrTTL.
func TestReviewsKeepsTheRowsOfAFailedFetch(t *testing.T) {
	e := reviewsSetup(t)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{{repo: "acme/api", n: 1, title: "t"}}})
	e.fetched("")
	e.clock.Advance(reviewsTTL)
	e.answer(true, "", testkit.InboxAnswer{Stdout: `{"errors":[{"message":"Something went wrong"}]}`, Err: errors.New("exit status 1")})
	got := e.fetched("")
	if len(got.PRs) != 1 || got.Error != "Something went wrong" || !got.Stale {
		t.Errorf("after a failure: %d PRs, error %q, stale %v", len(got.PRs), got.Error, got.Stale)
	}
	calls := e.gh.Count()
	e.clock.Advance(reviewsErrTTL - time.Second)
	if e.get(""); e.gh.Count() != calls {
		t.Errorf("tried again within reviewsErrTTL")
	}
	e.clock.Advance(2 * time.Second)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{{repo: "acme/api", n: 1, title: "t"}, {repo: "acme/api", n: 2, title: "u"}}})
	if got := e.fetched(""); len(got.PRs) != 2 || got.Error != "" || got.Stale {
		t.Errorf("after the retry: %d PRs, error %q", len(got.PRs), got.Error)
	}
}

// With GitHub's budget low until it resets, nothing fetches.
func TestReviewsWaitsForGitHubsBudget(t *testing.T) {
	e := reviewsSetup(t)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{{repo: "acme/api", n: 1, title: "t"}}, remaining: 100})
	e.fetched("")
	e.clock.Advance(reviewsTTL)
	if got := e.get("?fresh=1"); e.gh.Count() != 1 || !got.Rate.Low {
		t.Errorf("fetched with the budget low: %d calls, %+v", e.gh.Count(), got.Rate)
	}
}

// The last good answer is kept on disk and served after a restart until it is fetched again.
func TestReviewsKeepsItsAnswerOnDisk(t *testing.T) {
	e := reviewsSetup(t)
	e.rl.cachePath = filepath.Join(t.TempDir(), "cache", reviewsCacheName)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{{repo: "acme/api", n: 1, title: "t"}},
		merged: []reviewsPRSpec{{repo: "acme/api", n: 2, title: "u", review: "APPROVED", mergedAt: "2026-11-05T10:00:00Z"}}})
	e.fetched("")
	if _, err := os.Stat(e.rl.cachePath); err != nil {
		t.Fatal(err)
	}
	again := reviewListNewOps(e.rl.S)
	again.now, again.run, again.cachePath = e.clock.Now, e.run, e.rl.cachePath
	again.ttl = time.Hour
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/prs/reviews", again.handleGet)
	got := testkit.Decode[ReviewsPayload](t, testkit.Call(t, mux, "GET", "/api/prs/reviews", nil))
	if len(got.PRs) != 1 || got.Me != "alice" || got.Stale || e.gh.Count() != 1 || got.PRs[0].Labels == nil {
		t.Errorf("after a restart: %+v, %d calls", got, e.gh.Count())
	}
	if len(got.Merged) != 1 || got.Merged[0].Merged != "2026-11-05T10:00:00Z" || got.Merged[0].Labels == nil {
		t.Errorf("the merged list after a restart: %+v", got.Merged)
	}

	testkit.WriteFile(t, e.rl.cachePath, `{"fetched":"2026-11-11T10:00:00Z","prs":[{"url":"https://github.com/acme/api/pull/1"}]}`)
	older := reviewListNewOps(e.rl.S)
	older.cachePath = e.rl.cachePath
	older.loadCache()
	if older.Held == nil || older.Held.Merged == nil || older.Held.PRs[0].Labels == nil {
		t.Errorf("a cache from before the merged list: %+v", older.Held)
	}

	testkit.WriteFile(t, e.rl.cachePath, "{broken")
	broken := reviewListNewOps(e.rl.S)
	broken.cachePath = e.rl.cachePath
	broken.loadCache()
	if broken.Held != nil {
		t.Errorf("a broken cache is read")
	}
}

// While GitHub is off the answer is empty and nothing fetches.
func TestReviewsWithoutGitHub(t *testing.T) {
	e := reviewsSetup(t)
	e.rl.S.Cfg.Tools = &configpkg.ToolsFound{Twg: true}
	got := e.get("")
	if len(got.PRs) != 0 || got.Teams == nil || got.Orgs == nil || e.gh.Count() != 0 {
		t.Errorf("GitHub off: %+v, %d calls", got, e.gh.Count())
	}
}

// The route is there only where the terminals are.
func TestReviewsRouteNeedsTerminals(t *testing.T) {
	for listen, want := range map[string]int{"127.0.0.1:7878": http.StatusOK, "0.0.0.0:7878": http.StatusNotFound} {
		s := server.ServerWith(&configpkg.Config{Listen: listen})
		s.Cfg.Tools = &configpkg.ToolsFound{}
		mux := http.NewServeMux()
		registerReviewList(s, mux)
		mux.Handle("/", http.NotFoundHandler())
		if rec := testkit.Call(t, mux, "GET", "/api/prs/reviews", nil); rec.Code != want {
			t.Errorf("listening on %s: %d, want %d", listen, rec.Code, want)
		}
	}
}

// review_orgs takes GitHub logins, kept once each ignoring case; anything else stops the start.
func TestReviewOrgsSetting(t *testing.T) {
	for value, want := range map[string][]string{
		`["acme","Acme","acme-labs","a1"]`: {"acme", "acme-labs", "a1"},
		`[]`:                               {},
		`null`:                             {},
	} {
		c, err := configpkg.LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","review_orgs":`+value+`}`))
		if err != nil {
			t.Fatalf("%s: %v", value, err)
		}
		if got := textx.OrEmpty(c.EffectiveReviewOrgs()); !slices.Equal(got, want) {
			t.Errorf("%s: %q, want %q", value, got, want)
		}
	}
	for _, value := range []string{`["-acme"]`, `["acme-"]`, `["ac--me"]`, `["acme/api"]`, `[""]`, `["` + strings.Repeat("a", 40) + `"]`} {
		if _, err := configpkg.LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","review_orgs":`+value+`}`)); err == nil || !strings.Contains(err.Error(), "review_orgs") {
			t.Errorf("review_orgs %s: %v, want an error naming review_orgs", value, err)
		}
	}
	if got := (&configpkg.Config{ReviewOrgs: []string{"a b"}}).EffectiveReviewOrgs(); got != nil {
		t.Errorf("a review_orgs loadConfig refuses gives %q", got)
	}
}

// A PR whose author review_teams lists is of their team: its ticket's when that is one of theirs,
// else yours when they are on it, else their first; any other PR is of its ticket's team. A team is
// keyed by a Jira team's ID, or a name, which is that Jira team's when a ticket names it so, else a
// team of its own.
func TestReviewsTeamsByAuthor(t *testing.T) {
	e := reviewsSetup(t)
	e.rl.S.Cfg.ReviewTeams = map[string][]string{"platform": {"Carol", "erin"}, reviewsReports: {"dave", "erin"}, "Mobile": {"frank"}}
	e.jira.teams = map[string]string{"PROJ-1001": reviewsTeamJSON(reviewsPlatform, "Platform"), "PROJ-1002": reviewsTeamJSON(reviewsReports, "Reports"),
		"PROJ-1003": ""}
	pr := func(n int, title, author string) reviewsPRSpec {
		return reviewsPRSpec{repo: "acme/api", n: n, title: title, author: author}
	}
	platform, reports := reviewsTeamRef{reviewsPlatform, "Platform"}, reviewsTeamRef{reviewsReports, "Reports"}
	mobile := reviewsTeamRef{reviewsNamedTeam + "mobile", "Mobile"}
	cases := []struct {
		spec    reviewsPRSpec
		team    reviewsTeamRef
		by      string
		section string
	}{
		{pr(1, "PROJ-1003 no team", "carol"), platform, reviewsByAuthor, reviewsTeam},
		{pr(2, "PROJ-1002 another team's ticket", "carol"), platform, reviewsByAuthor, reviewsTeam},
		{pr(3, "PROJ-1002 unlisted author", "bob"), reports, reviewsByTicket, reviewsOther},
		{pr(4, "PROJ-1003 no team", "dave"), reports, reviewsByAuthor, reviewsOther},
		{pr(5, "no ticket", "frank"), mobile, reviewsByAuthor, reviewsOther},
		{pr(6, "PROJ-1002 one of theirs", "erin"), reports, reviewsByTicket, reviewsOther},
		{pr(7, "PROJ-1003 no team", "erin"), platform, reviewsByAuthor, reviewsTeam},
		{pr(8, "no ticket", "bob"), reviewsTeamRef{}, "", reviewsOther},
	}
	var specs []reviewsPRSpec
	for _, c := range cases {
		specs = append(specs, c.spec)
	}
	e.page(true, "", reviewsPage{all: specs})
	got := e.fetched("")
	rows := reviewsByURL(t, got)
	for _, c := range cases {
		row := rows[c.spec.url()]
		if row.Team != c.team || row.TeamBy != c.by || row.Section != c.section {
			t.Errorf("#%d %s by %s: team %+v by %q, section %s; want %+v by %q, %s", c.spec.n, c.spec.title, c.spec.author, row.Team, row.TeamBy, row.Section, c.team, c.by, c.section)
		}
	}
	want := []reviewsTeamCount{{reviewsPlatform, "Platform", 3}, {mobile.ID, "Mobile", 1}, {reviewsReports, "Reports", 3}, {"", "No team", 1}}
	if !reflect.DeepEqual(got.Teams, want) {
		t.Errorf("teams %+v, want %+v", got.Teams, want)
	}
}

// Without Jira's teams review_teams alone gives them, and your team is the first to list you.
func TestReviewsTeamsByAuthorWithoutJira(t *testing.T) {
	e := reviewsSetup(t)
	e.rl.S.Cfg.TwgCLI = ""
	e.rl.S.Cfg.ReviewTeams = map[string][]string{"Platform": {"alice", "carol"}, reviewsReports: {"dave"}}
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{{repo: "acme/api", n: 1, title: "PROJ-1001 a", author: "carol"},
		{repo: "acme/api", n: 2, title: "b", author: "dave"}, {repo: "acme/api", n: 3, title: "c", author: "bob"}}})
	got := e.fetched("")
	mine := reviewsTeamRef{reviewsNamedTeam + "platform", "Platform"}
	if got.Jira || got.MyTeam == nil || *got.MyTeam != mine || e.names != 0 {
		t.Errorf("jira %v, myTeam %+v, names read %d", got.Jira, got.MyTeam, e.names)
	}
	rows := reviewsByURL(t, got)
	if r := rows["https://github.com/acme/api/pull/1"]; r.Team != mine || r.Section != reviewsTeam || r.Ticket != nil {
		t.Errorf("carol's: %+v", r)
	}
	if r := rows["https://github.com/acme/api/pull/2"]; r.Team != (reviewsTeamRef{reviewsReports, reviewsReports}) || r.Section != reviewsOther {
		t.Errorf("dave's: %+v", r)
	}
	want := []reviewsTeamCount{{mine.ID, "Platform", 1}, {reviewsReports, reviewsReports, 1}, {"", "No team", 1}}
	if !reflect.DeepEqual(got.Teams, want) {
		t.Errorf("teams %+v", got.Teams)
	}
}

// review_teams takes teams keyed by a Jira team's ID or ARI, or a name, and GitHub logins, each kept
// once ignoring case; anything else stops the start.
func TestReviewTeamsSetting(t *testing.T) {
	c, err := configpkg.LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","review_teams":{"Mobile":["frank","Frank","f-g"],"ari:cloud:identity::team/`+
		strings.ToUpper(reviewsReports[:8])+reviewsReports[8:]+`":["dave"]}}`))
	if err != nil {
		t.Fatal(err)
	}
	want := []configpkg.ReviewTeam{{Key: "Mobile", Logins: []string{"frank", "f-g"}}, {Key: "ari:cloud:identity::team/" + reviewsReports, ID: reviewsReports, Logins: []string{"dave"}}}
	if got := c.EffectiveReviewTeams(); !reflect.DeepEqual(got, want) {
		t.Errorf("%+v, want %+v", got, want)
	}
	for _, value := range []string{`{"":["a"]}`, `{" ":["a"]}`, `{"a\nb":["a"]}`, `{"Mobile":["-a"]}`, `{"Mobile":["a/b"]}`, `{"Mobile":[""]}`,
		`{"` + strings.Repeat("a", 101) + `":[]}`} {
		if _, err := configpkg.LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","review_teams":`+value+`}`)); err == nil || !strings.Contains(err.Error(), "review_teams") {
			t.Errorf("review_teams %s: %v, want an error naming review_teams", value, err)
		}
	}
	if got := (&configpkg.Config{ReviewTeams: map[string][]string{"x": {"a b"}}}).EffectiveReviewTeams(); got != nil {
		t.Errorf("a review_teams loadConfig refuses gives %+v", got)
	}
}

// The merged list holds the PRs of others you reviewed that merged lately, the latest merged first,
// each with its merge time, size and checks, its ticket and its team as an open PR gets them (its
// author's in review_teams, else its ticket's), and section merged; none of them is in prs nor
// counted in teams, and every open PR says merged "".
func TestReviewsMerged(t *testing.T) {
	e := reviewsSetup(t)
	e.rl.S.Cfg.ReviewTeams = map[string][]string{"Mobile": {"frank"}}
	e.jira.teams = map[string]string{"PROJ-1001": reviewsTeamJSON(reviewsPlatform, "Platform"), "PROJ-1002": reviewsTeamJSON(reviewsReports, "Reports")}
	open := reviewsPRSpec{repo: "acme/api", n: 1, title: "PROJ-1001 Export invoices as CSV", requested: true}
	early := reviewsPRSpec{repo: "acme/api", n: 2, title: "PROJ-1002 Show totals", review: "APPROVED", rollup: "SUCCESS", mergedAt: "2026-11-03T10:00:00Z"}
	late := reviewsPRSpec{repo: "elsewhere/lib", n: 3, title: "Tidy the readme", author: "frank", review: "COMMENTED", mergedAt: "2026-11-09T10:00:00Z"}
	e.page(true, "", reviewsPage{requested: []reviewsPRSpec{open}, all: []reviewsPRSpec{open}, merged: []reviewsPRSpec{early, late}})
	got := e.fetched("")
	if len(got.PRs) != 1 || got.PRs[0].URL != open.url() || got.PRs[0].Merged != "" || got.PRs[0].Section != reviewsNeeds {
		t.Errorf("prs %+v", got.PRs)
	}
	if len(got.Merged) != 2 || got.Merged[0].URL != late.url() || got.Merged[1].URL != early.url() {
		t.Fatalf("merged %+v, want #3 then #2", got.Merged)
	}
	if r := got.Merged[1]; r.Merged != early.mergedAt || r.Section != reviewsMerged || r.Additions != 12 || r.CI != reviewsCIPass ||
		r.Ticket == nil || r.Team != (reviewsTeamRef{reviewsReports, "Reports"}) || r.TeamBy != reviewsByTicket || r.MyReview != "APPROVED" {
		t.Errorf("merged by ticket: %+v", r)
	}
	if r := got.Merged[0]; r.Merged != late.mergedAt || r.Section != reviewsMerged || r.Team != (reviewsTeamRef{reviewsNamedTeam + "mobile", "Mobile"}) || r.TeamBy != reviewsByAuthor {
		t.Errorf("merged by author: %+v", r)
	}
	want := []reviewsTeamCount{{reviewsPlatform, "Platform", 1}, {"", "No team", 0}}
	if !reflect.DeepEqual(got.Teams, want) {
		t.Errorf("teams %+v, want %+v", got.Teams, want)
	}
	if calls := e.jira.log(); !reflect.DeepEqual(calls, [][]string{{"PROJ-1001", "PROJ-1002"}}) {
		t.Errorf("Jira queries %q", calls)
	}

	e = reviewsSetup(t)
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{open}})
	if got := e.fetched(""); got.Merged == nil || len(got.Merged) != 0 {
		t.Errorf("none merged: %+v", got.Merged)
	}
	if got := reviewsEmpty(); got.Merged == nil {
		t.Errorf("the empty answer's merged is null")
	}
}

// A ticket carries its type, its parent and its epic: a story's parent is its epic, a sub-task's
// parent its story, whose own parent, read after, is the epic; a ticket with neither has none. A
// story already read is not read again for its parent.
func TestReviewsTicketPlace(t *testing.T) {
	e := reviewsSetup(t)
	e.jira.teams = map[string]string{"PROJ-1001": "", "PROJ-1002": "", "PROJ-1003": "", "PROJ-1010": "", "PROJ-900": ""}
	e.jira.types = map[string]string{"PROJ-1002": "Sub-task", "PROJ-1003": "Sub-task", "PROJ-900": "Epic"}
	e.jira.parents = map[string]string{"PROJ-1001": "PROJ-900", "PROJ-1002": "PROJ-1010", "PROJ-1003": "PROJ-1001", "PROJ-1010": "PROJ-900"}
	e.page(true, "", reviewsPage{all: []reviewsPRSpec{
		{repo: "acme/api", n: 1, title: "PROJ-1001 a"}, {repo: "acme/api", n: 2, title: "PROJ-1002 b"},
		{repo: "acme/api", n: 3, title: "PROJ-1003 c"}, {repo: "acme/api", n: 4, title: "PROJ-1004 d"},
	}})
	e.jira.teams["PROJ-1004"] = ""
	got := reviewsByURL(t, e.fetched(""))
	place := func(n int) string {
		tk := got[fmt.Sprintf("https://github.com/acme/api/pull/%d", n)].Ticket
		if tk == nil {
			return "no ticket"
		}
		key := func(r *reviewsIssueRef) string {
			if r == nil {
				return "-"
			}
			return fmt.Sprintf("%s(%s,%v)", r.Key, r.Type, r.Epic)
		}
		return tk.Type + " " + key(tk.Parent) + " " + key(tk.Epic)
	}
	for n, want := range map[int]string{
		1: "Story PROJ-900(Epic,true) PROJ-900(Epic,true)",
		2: "Sub-task PROJ-1010(Story,false) PROJ-900(Epic,true)",
		3: "Sub-task PROJ-1001(Story,false) PROJ-900(Epic,true)",
		4: "Story - -",
	} {
		if p := place(n); p != want {
			t.Errorf("#%d: %s, want %s", n, p, want)
		}
	}
	if r := got["https://github.com/acme/api/pull/2"].Ticket.Epic; r.Summary != "PROJ-900 summary" {
		t.Errorf("the epic's summary %q", r.Summary)
	}
	if calls := e.jira.log(); !reflect.DeepEqual(calls, [][]string{{"PROJ-1001", "PROJ-1002", "PROJ-1003", "PROJ-1004"}, {"PROJ-1010"}}) {
		t.Errorf("Jira queries %q", calls)
	}
}
