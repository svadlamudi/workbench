//go:build darwin || linux

package cli

import (
	"encoding/json"
	"strings"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/review"
)

type askCmdRun struct {
	code int
	out  askCmdOut
	raw  string
}

func askCmdIn(e *review.ReviewEnv, t *testing.T, stdin string, args ...string) askCmdRun {
	t.Helper()
	var out, errOut strings.Builder
	env := map[string]string{configpkg.AgentConfigEnv: e.Srv.Cfg.Path, "HOME": e.Root}
	c := askCmd{getenv: func(k string) string { return env[k] }, in: strings.NewReader(stdin), out: &out, errOut: &errOut}
	r := askCmdRun{code: c.run(args), raw: out.String()}
	if err := json.Unmarshal([]byte(r.raw), &r.out); err != nil {
		t.Fatalf("stdout is no JSON object: %v\n%s", err, r.raw)
	}
	return r
}

// An agent raises an ask with options and an explainer, then marks it obsolete; another one done.
func TestAskCmdRoundTrip(t *testing.T) {
	e := review.NewReviewEnv(t)
	e.ServeReviews(t)
	r := askCmdIn(e, t, "## Why\n\nThe API caps retries.\n", "set", "--workspace", "DEMO-7", "--kind", "decision", "--title", "Where does the retry ceiling live?",
		"--option", "Per account|one account cannot starve the others|recommended", "--option", "Global|simpler", "--explainer", "-", "--ref", "R-04", "--asked-by", "planner agent")
	if r.code != reviewExitOK || r.out.Ask == nil || r.out.Workspace != e.WS {
		t.Fatalf("set: %+v\n%s", r, r.raw)
	}
	a := *r.out.Ask
	if a.Key != "DEMO-7" || len(a.Options) != 2 || !a.Options[0].Recommended || a.Options[1].Detail != "simpler" || a.Explainer != "## Why\n\nThe API caps retries.\n" || a.State != "open" {
		t.Errorf("the ask set: %+v", a)
	}
	r = askCmdIn(e, t, "", "obsolete", "--id", a.ID, "--why", "plan v2 settled it", "--workspace", "DEMO-7")
	if r.code != reviewExitOK || r.out.Ask.State != "obsolete" || r.out.Ask.ObsoleteWhy != "plan v2 settled it" {
		t.Errorf("obsolete: %+v", r)
	}
	r = askCmdIn(e, t, "", "set", "--workspace", "DEMO-7", "--kind", "signin", "--title", "Sign in to the sandbox")
	r = askCmdIn(e, t, "", "done", "--id", r.out.Ask.ID, "--workspace", "DEMO-7")
	if r.code != reviewExitOK || r.out.Ask.State != "answered" {
		t.Errorf("done: %+v", r)
	}
	for name, args := range map[string][]string{
		"no verb":      {},
		"bad kind":     {"set", "--workspace", "DEMO-7", "--kind", "poll", "--title", "x"},
		"done, no id":  {"done"},
		"unknown flag": {"set", "--colour", "red"},
	} {
		if r := askCmdIn(e, t, "", args...); r.code != reviewExitRefused || r.out.Error == "" {
			t.Errorf("%s: %+v", name, r)
		}
	}
}
