package config

import (
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// checks takes a repo's name as granular_repos does, in lower case, and a command of one line, or
// "off"; a value it refuses names the repo.
func TestParseChecks(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		checks map[string]string
		want   map[string]string
		err    string
	}{
		{"none", nil, map[string]string{}, ""},
		{"commands and off", map[string]string{"API": " make typecheck ", "web": "off"}, map[string]string{"api": "make typecheck", "web": "off"}, ""},
		{"an empty command", map[string]string{"api": "  "}, nil, `checks "api": the command is empty: name one, or "off"`},
		{"two lines", map[string]string{"api": "make\nmake vet"}, nil, `checks "api": the command must be one line of at most 1000 bytes`},
		{"too long", map[string]string{"api": strings.Repeat("x", 1001)}, nil, `checks "api": the command must be one line of at most 1000 bytes`},
		{"no repo's name", map[string]string{"api/web": "make"}, nil, `checks "api/web" is not a repo's name such as api (letters, digits, dots, dashes and underscores)`},
	} {
		got, err := parseChecks(tc.checks)
		if msg := errText(err); msg != tc.err || !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: %v, %q; want %v, %q", tc.name, got, msg, tc.want, tc.err)
		}
	}
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func TestCheckTimeoutAndParallel(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		in   string
		want time.Duration
		err  string
	}{
		{"", 5 * time.Minute, ""},
		{"90s", 90 * time.Second, ""},
		{"30m", 30 * time.Minute, ""},
		{"5", 0, `check_timeout "5" is not a duration such as "5m"`},
		{"9s", 0, `check_timeout "9s" is not between 10s and 30m`},
		{"31m", 0, `check_timeout "31m" is not between 10s and 30m`},
	} {
		got, err := parseCheckTimeout(tc.in)
		if got != tc.want || errText(err) != tc.err {
			t.Errorf("check_timeout %q: %s, %v; want %s, %q", tc.in, got, err, tc.want, tc.err)
		}
	}
	for _, tc := range []struct {
		in, want int
		err      string
	}{
		{0, 2, ""},
		{1, 1, ""},
		{8, 8, ""},
		{9, 2, "check_parallel 9 is not between 1 and 8 (0 for 2)"},
		{-1, 2, "check_parallel -1 is not between 1 and 8 (0 for 2)"},
	} {
		c := &Config{CheckParallel: tc.in}
		if got, err := c.EffectiveCheckParallel(), checkCheckParallel(tc.in); got != tc.want || errText(err) != tc.err {
			t.Errorf("check_parallel %d: %d, %v; want %d, %q", tc.in, got, err, tc.want, tc.err)
		}
	}
}

// The ticket plugin's repos.<name>.build fill in the repos Workbench's checks leaves out; a repo
// checks names takes Workbench's. A build it would refuse is left out, and a problem.
func TestChecksFromTheTicketPlugin(t *testing.T) {
	LookUpTicketPlugin(t)
	claude, dir := pluginConfigTool(t)
	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{
  "repos": {"api": {"build": "make typecheck"}, "Worker": {"build": "off", "granular": true}, "web": {"build": "npm run tc"},
    "docs": {"build": ""}, "lib": {}}}`)
	c := &Config{ClaudeConfigDir: claude}
	if got, want := c.EffectiveChecks(), map[string]string{"api": "make typecheck", "worker": "off", "web": "npm run tc"}; !reflect.DeepEqual(got, want) || c.SettingSource("checks") != SourcePlugin {
		t.Errorf("the plugin's: %v from %s, want %v from the plugin", got, c.SettingSource("checks"), want)
	}
	if got := TicketPluginConfigProblem(c); got != `the ticket plugin's config: repos.docs.build: checks "docs": the command is empty: name one, or "off": Workbench leaves these out and keeps its own` {
		t.Errorf("problem: %q", got)
	}
	c.Checks = map[string]string{"web": "make web-check", "Infra": "terraform validate"}
	c.Sources = map[string]string{"checks": SourceProfile}
	if got, want := c.EffectiveChecks(), map[string]string{"api": "make typecheck", "worker": "off", "web": "make web-check", "infra": "terraform validate"}; !reflect.DeepEqual(got, want) || c.SettingSource("checks") != SourceProfile {
		t.Errorf("the profile's over the plugin's: %v from %s, want %v from the profile", got, c.SettingSource("checks"), want)
	}
}
