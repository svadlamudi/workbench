//go:build darwin || linux

package review

import (
	"context"
	"errors"
	"net/http"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// prRepo makes a PR's worktree at ws/dir with a commit per subject, each writing a.go; it answers
// each commit's sha by subject.
func prRepo(t *testing.T, ws, dir string, subjects ...string) map[string]string {
	t.Helper()
	testkit.Git(t, ws, "init", "-q", "-b", "main", dir)
	shas := map[string]string{}
	for i, s := range subjects {
		testkit.WriteFile(t, filepath.Join(ws, dir, "a.go"), strings.Repeat("line\n", i+1))
		testkit.Git(t, filepath.Join(ws, dir), "add", "-A")
		testkit.Git(t, filepath.Join(ws, dir), "commit", "-q", "-m", s)
		out, err := exec.Command("git", "-C", filepath.Join(ws, dir), "rev-parse", "HEAD").Output()
		if err != nil {
			t.Fatal(err)
		}
		shas[s] = strings.TrimSpace(string(out))
	}
	return shas
}

// A review's changes run from the head it was posted on to the next review's head on that PR, or to
// its head on GitHub now; a head the worktree lacks is "not up to date", never fetched.
func TestReviewChanges(t *testing.T) {
	testkit.GitEnv(t)
	ws := t.TempDir()
	api := prRepo(t, ws, "api-308", "posted", "keep the reason", "read once")
	web := prRepo(t, ws, "web-44", "posted web")
	const apiURL, webURL = "https://github.com/acme/api/pull/308", "https://github.com/acme/web/pull/44"
	prs := []config.AskspaceReviewPR{{URL: apiURL, Dir: "api-308"}, {URL: webURL, Dir: "web-44"}}
	t0 := time.Date(2026, 12, 18, 9, 0, 0, 0, time.UTC)
	rec := func(url, head string, at time.Duration) PublishRecord {
		return PublishRecord{URL: url, Head: head, At: t0.Add(at), Event: "request_changes"}
	}
	type repo struct {
		Repo, Error string
		Behind      bool
		Files       int
		Adds        int
		Commits     []string
	}
	cases := []struct {
		name  string
		recs  []PublishRecord
		n     int
		now   map[string]string // GitHub's head by PR url; missing: GitHub cannot be read
		to    int
		none  string
		repos []repo
		asked []string // the PRs whose head GitHub was asked for
	}{
		{name: "one review, pushed since: to GitHub's head now",
			recs: []PublishRecord{rec(apiURL, api["posted"], 0)}, n: 1, now: map[string]string{apiURL: api["read once"]},
			repos: []repo{{Repo: "api-308", Files: 1, Adds: 2, Commits: []string{"read once", "keep the reason"}}}, asked: []string{apiURL}},
		{name: "two PRs posted together are one review, each its own repo",
			recs: []PublishRecord{rec(apiURL, api["posted"], 0), rec(webURL, web["posted web"], time.Minute)}, n: 1,
			now:   map[string]string{apiURL: api["keep the reason"], webURL: web["posted web"]},
			repos: []repo{{Repo: "api-308", Files: 1, Adds: 1, Commits: []string{"keep the reason"}}, {Repo: "web-44", Commits: []string{}}}, asked: []string{apiURL, webURL}},
		{name: "an older review runs to the next review's head, GitHub not asked",
			recs: []PublishRecord{rec(apiURL, api["posted"], 0), rec(apiURL, api["keep the reason"], 3*time.Hour)}, n: 1, to: 2,
			repos: []repo{{Repo: "api-308", Files: 1, Adds: 1, Commits: []string{"keep the reason"}}}},
		{name: "the latest of two runs to GitHub's head now",
			recs: []PublishRecord{rec(apiURL, api["posted"], 0), rec(apiURL, api["keep the reason"], 3*time.Hour)}, n: 2, now: map[string]string{apiURL: api["read once"]},
			repos: []repo{{Repo: "api-308", Files: 1, Adds: 1, Commits: []string{"read once"}}}, asked: []string{apiURL}},
		{name: "a head the worktree lacks: not up to date",
			recs: []PublishRecord{rec(apiURL, api["posted"], 0)}, n: 1, now: map[string]string{apiURL: strings.Repeat("c", 40)}, none: notUpToDate,
			repos: []repo{{Repo: "api-308", Error: notUpToDate, Behind: true}}, asked: []string{apiURL}},
		{name: "one PR behind of two: the other is still diffed",
			recs: []PublishRecord{rec(apiURL, api["posted"], 0), rec(webURL, web["posted web"], 0)}, n: 1,
			now:   map[string]string{apiURL: api["keep the reason"], webURL: strings.Repeat("d", 40)},
			repos: []repo{{Repo: "api-308", Files: 1, Adds: 1, Commits: []string{"keep the reason"}}, {Repo: "web-44", Error: notUpToDate, Behind: true}}, asked: []string{apiURL, webURL}},
		{name: "GitHub cannot be read: said on the PR",
			recs: []PublishRecord{rec(apiURL, api["posted"], 0)}, n: 1,
			repos: []repo{{Repo: "api-308", Error: "cannot read its head on GitHub: offline"}}, asked: []string{apiURL}},
		{name: "a record with no head",
			recs: []PublishRecord{rec(apiURL, "", 0)}, n: 1, now: map[string]string{apiURL: api["posted"]},
			repos: []repo{{Repo: "api-308", Error: "the review kept no head"}}, asked: []string{apiURL}},
		{name: "a PR no longer of the space",
			recs: []PublishRecord{rec("https://github.com/acme/api/pull/9", api["posted"], 0)}, n: 1,
			repos: []repo{{Repo: "https://github.com/acme/api/pull/9", Error: "no longer a PR of this space"}}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			asked := []string{}
			ch := reviewChanges(context.Background(), ws, prs, reviewWaves(c.recs), c.n, func(pr config.AskspaceReviewPR) (string, error) {
				asked = append(asked, pr.URL)
				if h, ok := c.now[pr.URL]; ok {
					return h, nil
				}
				return "", errors.New("offline")
			})
			got := []repo{}
			for _, r := range ch.Repos {
				x := repo{Repo: r.Repo, Error: r.Error, Behind: r.Behind, Files: len(r.Files)}
				for _, f := range r.Files {
					x.Adds += f.Adds
				}
				if r.Commits != nil {
					x.Commits = []string{}
					for _, k := range r.Commits {
						x.Commits = append(x.Commits, k.Subject)
					}
				}
				got = append(got, x)
			}
			if !reflect.DeepEqual(got, c.repos) || ch.From != c.n || ch.To != c.to || ch.None != c.none || !reflect.DeepEqual(asked, append([]string{}, c.asked...)) {
				t.Errorf("got from %d to %d none %q %+v asked %q\nwant from %d to %d none %q %+v asked %q", ch.From, ch.To, ch.None, got, asked, c.n, c.to, c.none, c.repos, c.asked)
			}
		})
	}
}

// Reviews posted within two minutes of the first of a review are that review; later ones the next.
func TestReviewWaves(t *testing.T) {
	t0 := time.Date(2026, 12, 18, 9, 0, 0, 0, time.UTC)
	at := func(d time.Duration, url string) PublishRecord { return PublishRecord{At: t0.Add(d), URL: url} }
	cases := []struct {
		name string
		recs []PublishRecord
		want [][]string
	}{
		{name: "none", want: nil},
		{name: "together", recs: []PublishRecord{at(0, "a"), at(90*time.Second, "b")}, want: [][]string{{"a", "b"}}},
		{name: "counted from the first, not the last", recs: []PublishRecord{at(0, "a"), at(100*time.Second, "b"), at(200*time.Second, "c")}, want: [][]string{{"a", "b"}, {"c"}}},
		{name: "kept out of order", recs: []PublishRecord{at(time.Hour, "b"), at(0, "a")}, want: [][]string{{"a"}, {"b"}}},
	}
	for _, c := range cases {
		var got [][]string
		for _, w := range reviewWaves(c.recs) {
			urls := []string{}
			for _, r := range w {
				urls = append(urls, r.URL)
			}
			got = append(got, urls)
		}
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// The route refuses a review that is no number and one never posted.
func TestReviewChangesRoute(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	ghReviewEnvDrafts(e)
	cases := []struct {
		review string
		code   int
	}{{"", http.StatusBadRequest}, {"x", http.StatusBadRequest}, {"0", http.StatusBadRequest}, {"1", http.StatusNotFound}}
	for _, c := range cases {
		rec := testkit.Call(t, e.Mux, "GET", "/api/reviews/rereview/changes?workspace="+e.Space+"&review="+c.review, nil)
		if rec.Code != c.code {
			t.Errorf("review %q: %d %s, want %d", c.review, rec.Code, rec.Body, c.code)
		}
	}
}
