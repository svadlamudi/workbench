//go:build darwin || linux

package review

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// reviewsExtraEnv answers the extra route's calls: each search with the merged PRs given, each link
// with its PR (none for one not given), the details as the list's env does; it logs each call's fields.
func reviewsExtraEnv(t *testing.T, merged []reviewsPRSpec, links map[string]reviewsPRSpec) (*reviewsEnv, *[][]string) {
	e := reviewsSetup(t)
	e.mux.HandleFunc("GET /api/prs/reviews/extra", e.rl.handleExtra)
	for _, s := range merged {
		e.specs[s.id()] = s
	}
	for _, s := range links {
		e.specs[s.id()] = s
	}
	calls := &[][]string{}
	run := e.rl.run
	e.rl.run = func(ctx context.Context, argv []string) ([]byte, []byte, error) {
		q := ""
		var fields []string
		for i, a := range argv {
			if v, ok := strings.CutPrefix(a, "query="); ok {
				q = v
			} else if i > 0 && argv[i-1] == "-f" {
				fields = append(fields, a)
			}
		}
		if !strings.Contains(q, "query: $s0") && !strings.Contains(q, "resource(url: $u0)") {
			return run(ctx, argv)
		}
		*calls = append(*calls, fields)
		data := map[string]any{"viewer": map[string]any{"login": "alice"}, "rateLimit": map[string]any{"cost": 1, "remaining": 4900, "resetAt": "2026-11-11T12:00:00Z"}}
		for _, f := range fields {
			name, value, _ := strings.Cut(f, "=")
			switch {
			case strings.HasPrefix(name, "s"):
				var nodes []any
				for _, s := range merged {
					nodes = append(nodes, s.node())
				}
				data[name] = map[string]any{"nodes": textx.OrEmpty(nodes)}
			case strings.HasPrefix(name, "u"):
				if s, ok := links[value]; ok {
					data[name] = s.node()
				} else {
					data[name] = nil
				}
			}
		}
		out, _ := json.Marshal(map[string]any{"data": data})
		return out, nil, nil
	}
	return e, calls
}

func (e *reviewsEnv) extra(query string) reviewsExtraAnswer {
	e.t.Helper()
	rec := testkit.Call(e.t, e.mux, "GET", "/api/prs/reviews/extra"+query, nil)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("GET /api/prs/reviews/extra%s: %d %s", query, rec.Code, rec.Body)
	}
	return testkit.Decode[reviewsExtraAnswer](e.t, rec)
}

// The extra route answers the merged PRs of the keys asked after, a PR found counting for its own
// ticket alone (a search's fuzzy matches left out), and the PRs of the links, closed ones too, each
// with its details and reviews; within reviewsExtraTTL it asks GitHub nothing again.
func TestReviewsExtra(t *testing.T) {
	sib := reviewsPRSpec{repo: "acme/api", n: 5, title: "PROJ-1001 Page it", mergedAt: "2026-11-09T10:00:00Z", rollup: "SUCCESS", others: []string{"carol APPROVED 2026-11-08T10:00:00Z"}}
	fuzzy := reviewsPRSpec{repo: "acme/api", n: 6, title: "PROJ-1009 Not this one", mergedAt: "2026-11-09T11:00:00Z"}
	held := reviewsPRSpec{repo: "acme/web", n: 9, title: "PROJ-1003 Dropped", closedAt: "2026-11-10T09:00:00Z"}
	e, calls := reviewsExtraEnv(t, []reviewsPRSpec{sib, fuzzy}, map[string]reviewsPRSpec{held.url(): held})
	got := e.extra("?keys=PROJ-1001,proj-1002,PROJ-1001&urls=" + held.url() + "," + "https://github.com/acme/web/pull/404")
	if got.Error != "" || len(got.PRs) != 2 {
		t.Fatalf("answer %+v", got)
	}
	m, c := got.PRs[0], got.PRs[1]
	if m.URL != sib.url() || m.Merged != sib.mergedAt || m.Closed != "" || m.Section != reviewsMerged || m.Key != "PROJ-1001" || m.Additions != 12 || m.CI != reviewsCIPass ||
		!reflect.DeepEqual(m.Reviews, []reviewsBy{{Login: "carol", State: "APPROVED", At: "2026-11-08T10:00:00Z"}}) {
		t.Errorf("merged row %+v", m)
	}
	if c.URL != held.url() || c.Closed != held.closedAt || c.Merged != "" || c.Section != reviewsMerged {
		t.Errorf("held row %+v", c)
	}
	want := [][]string{{`s0=is:pr is:merged org:acme "PROJ-1001" OR "PROJ-1002"`, "u0=" + held.url(), "u1=https://github.com/acme/web/pull/404"}}
	if !reflect.DeepEqual(*calls, want) {
		t.Errorf("calls %q, want %q", *calls, want)
	}

	e.clock.Advance(reviewsExtraTTL - 1)
	if again := e.extra("?keys=PROJ-1001&urls=" + held.url()); len(again.PRs) != 2 || len(*calls) != 1 {
		t.Errorf("within the TTL: %d rows, %d calls", len(again.PRs), len(*calls))
	}
	e.clock.Advance(2)
	e.extra("?keys=PROJ-1001")
	if len(*calls) != 2 || !slices.Equal((*calls)[1], []string{`s0=is:pr is:merged org:acme "PROJ-1001"`}) {
		t.Errorf("after the TTL, calls %q", *calls)
	}

	for _, bad := range []string{"?keys=nope", "?urls=https://example.com/acme/api/pull/1", "?urls=https://github.com/acme/api/issues/1"} {
		if rec := testkit.Call(t, e.mux, "GET", "/api/prs/reviews/extra"+bad, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d", bad, rec.Code)
		}
	}
	if got := e.extra(""); got.PRs == nil || len(got.PRs) != 0 {
		t.Errorf("nothing asked: %+v", got)
	}
}

// Many keys and links go in several calls, reviewsExtraSearches searches and reviewsExtraLinks links
// each, reviewsExtraKeysPerSearch keys a search.
func TestReviewsExtraArgs(t *testing.T) {
	argv := reviewsExtraArgs([]string{"acme", "beta"}, [][]string{{"A-1", "B-2"}}, []string{"https://github.com/acme/api/pull/1"})
	q := argv[slices.Index(argv, "-f")+1]
	for _, part := range []string{"query($s0: String!, $u0: URI!)", "s0: search(type: ISSUE, query: $s0, first: 40)", "u0: resource(url: $u0) { ... on PullRequest { ...PR } }"} {
		if !strings.Contains(q, part) {
			t.Errorf("query lacks %q:\n%s", part, q)
		}
	}
	if !slices.Contains(argv, `s0=is:pr is:merged org:acme org:beta "A-1" OR "B-2"`) {
		t.Errorf("argv %q", argv)
	}
	keys, urls, err := reviewsExtraAsk(strings.Repeat("AB-1,", 3)+"BC-2", "https://github.com/acme/api/pull/1/")
	if err != nil || !slices.Equal(keys, []string{"AB-1", "BC-2"}) || !slices.Equal(urls, []string{"https://github.com/acme/api/pull/1"}) {
		t.Errorf("ask %q %q %v", keys, urls, err)
	}
}
