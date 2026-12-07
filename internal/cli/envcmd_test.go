//go:build darwin || linux

package cli

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/testkit"
)

type envCmdRun struct {
	code   int
	out    envCmdOut
	raw    string
	errOut string
}

func envCmdIn(e *review.ReviewEnv, t *testing.T, stdin string, args ...string) envCmdRun {
	t.Helper()
	var out, errOut strings.Builder
	env := map[string]string{configpkg.AgentConfigEnv: e.Srv.Cfg.Path, "HOME": e.Root}
	now := func() time.Time { return time.Date(2026, 12, 4, 15, 0, 0, 0, time.UTC) }
	c := envCmd{getenv: func(k string) string { return env[k] }, in: strings.NewReader(stdin), out: &out, errOut: &errOut, now: now}
	r := envCmdRun{code: c.run(args), raw: out.String(), errOut: errOut.String()}
	if strings.Contains(r.raw+r.errOut, testkit.ReviewCmdPassword) {
		t.Errorf("it printed the password: %+v", r)
	}
	if err := json.Unmarshal([]byte(r.raw), &r.out); err != nil {
		t.Fatalf("stdout is no JSON object: %v\n%s", err, r.raw)
	}
	return r
}

// A skill sets its ticket's sandbox by the key, changes it from a path in the workspace, lists and
// removes it.
func TestEnvCmdSetListRemove(t *testing.T) {
	e := review.NewReviewEnv(t)
	e.ServeReviews(t)
	r := envCmdIn(e, t, "", "DEMO-7", "set", "sandbox", "--kind", "sandbox", "--status", "creating", "--url", "https://e1.example.test",
		"--link", "Mail=https://mail.example.test/?a=b", "--field", "Id=e1", "--cmd", "SSH=ssh e1-api.example.test", "--author", "ticket")
	if r.code != reviewExitOK || r.out.Key != "DEMO-7" || r.out.Workspace != e.WS || r.out.Env == nil || r.out.Env.Status != "creating" ||
		len(r.out.Env.Links) != 1 || r.out.Env.Links[0].URL != "https://mail.example.test/?a=b" || r.out.Env.Author != "ticket" {
		t.Fatalf("set: %+v\n%s", r, r.raw)
	}
	r = envCmdIn(e, t, "Built from `main`.\n", filepath.Join(e.WS, "web"), "set", "sandbox", "--status=ready", "--tone", "ok",
		"--deployed", "api=abc1234@main", "--note-file", "-")
	if r.code != reviewExitOK || r.out.Env.Status != "ready" || r.out.Env.Kind != "sandbox" || len(r.out.Env.Deployed) != 1 ||
		r.out.Env.Deployed[0].Ref != "main" || r.out.Env.Deployed[0].At != "2026-12-04T15:00:00Z" || r.out.Env.Note != "Built from `main`." {
		t.Fatalf("second set: %+v\n%s", r, r.raw)
	}
	r = envCmdIn(e, t, "", "DEMO-7")
	if r.code != reviewExitOK || r.out.Envs == nil || len(*r.out.Envs) != 1 || r.out.Env != nil {
		t.Fatalf("list: %+v\n%s", r, r.raw)
	}
	r = envCmdIn(e, t, "", "DEMO-7", "set", "sandbox", "--field", "Password=x")
	if r.code != reviewExitRefused || !strings.Contains(r.out.Error, "names a secret") {
		t.Errorf("a secret: %+v", r)
	}
	// --patch sets exact deploy times, replacing the env whole; an option given applies after it.
	patch := `{"kind": "sandbox", "status": "ready", "replace": true, "deployed": [{"app": "web", "commit": "def5678", "at": "2026-12-01T09:00:00Z"}],
		"fields": [{"label": "Id", "value": "e1"}]}`
	r = envCmdIn(e, t, patch, "DEMO-7", "set", "sandbox", "--patch", "-", "--status", "up", "--author", "ticket")
	if r.code != reviewExitOK || r.out.Env.Status != "up" || r.out.Env.URL != "" || len(r.out.Env.Deployed) != 1 || r.out.Env.Deployed[0].At != "2026-12-01T09:00:00Z" ||
		len(r.out.Env.Fields) != 1 || r.out.Env.Author != "ticket" {
		t.Fatalf("--patch: %+v\n%s", r, r.raw)
	}
	for _, bad := range []string{`{"name": "other"}`, `{"colour": "red"}`, `not json`} {
		if r := envCmdIn(e, t, bad, "DEMO-7", "set", "sandbox", "--patch", "-"); r.code != reviewExitRefused || !strings.Contains(r.out.Error, "--patch") {
			t.Errorf("--patch %s: %+v", bad, r)
		}
	}
	r = envCmdIn(e, t, "", "DEMO-7", "remove", "sandbox")
	if r.code != reviewExitOK || len(r.out.Removed) != 1 || len(*r.out.Envs) != 0 {
		t.Fatalf("remove: %+v\n%s", r, r.raw)
	}
	r = envCmdIn(e, t, "", "DEMO-7", "remove", "sandbox")
	if r.code != reviewExitRefused || !strings.Contains(r.out.Error, "no env") {
		t.Errorf("removing it again: %+v", r)
	}
	r = envCmdIn(e, t, "", "DEMO-7", "remove", "--all")
	if r.code != reviewExitOK {
		t.Errorf("remove --all of none: %+v", r)
	}
}

func TestParseEnvCmd(t *testing.T) {
	now := time.Date(2026, 12, 4, 15, 0, 0, 0, time.UTC)
	bad := map[string][]string{
		"name the workspace":     {},
		"unknown verb":           {"DEMO-7", "show"},
		"bad env name":           {"DEMO-7", "set"},
		"go with set":            {"DEMO-7", "remove", "x", "--status", "up"},
		"--all goes with remove": {"DEMO-7", "--all"},
		"not both":               {"DEMO-7", "remove", "x", "--all"},
		"give <label>=<value>":   {"DEMO-7", "set", "x", "--link", "nolabel"},
		"needs a value":          {"DEMO-7", "set", "x", "--status"},
		"one env at a time":      {"DEMO-7", "set", "x", "y"},
		"--note or --note-file":  {"DEMO-7", "set", "x", "--note", "a", "--note-file", "-"},
		"unknown option":         {"DEMO-7", "--force"},
		"cannot both read stdin": {"DEMO-7", "set", "x", "--note-file", "-", "--patch", "-"},
	}
	for want, args := range bad {
		if _, err := parseEnvCmd(args, now); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: %v, want %q", args, err, want)
		}
	}
	c, err := parseEnvCmd([]string{"DEMO-7", "set", "sb", "--creds-file", "logins.json"}, now)
	if wd, _ := os.Getwd(); err != nil || c.patch.CredsFile == nil || *c.patch.CredsFile != filepath.Join(wd, "logins.json") {
		t.Errorf("--creds-file is made absolute: %+v %v", c.patch, err)
	}
	a, err := parseEnvCmd([]string{"DEMO-7", "set", "dev", "--deployed", "api=", "--clear", "note"}, now)
	if err != nil || a.verb != "set" || a.patch.Name != "dev" || len(a.patch.Deployed) != 1 || a.patch.Deployed[0].At != "" || a.patch.Clear[0] != "note" {
		t.Errorf("a removal of a deploy: %+v %v", a, err)
	}
}
