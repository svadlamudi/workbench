package config

import (
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// The build check (internal/tickets/stackcheck.go) runs a command in each repo of each group Break up
// changes makes. checks names a repo's own command, by the repo's name, or "off"; repos it leaves out
// go by what they hold (go.mod, package.json, Cargo.toml). The ticket plugin's config may name them
// too, as repos.<name>.build: a repo checks names takes its value, the plugin's fill in the rest.

const (
	CheckOff = "off" // a repo's checks value that turns its build check off

	checksMaxRepos   = 64
	checkCommandMax  = 1000 // bytes of a command
	CheckParallelDef = 2
	checkParallelMax = 8

	DefaultCheckTimeout = 5 * time.Minute
	minCheckTimeout     = 10 * time.Second
	maxCheckTimeout     = 30 * time.Minute
)

// parseChecks reads checks: repo names as granular_repos takes them, in lower case, each a command
// of one line or "off".
func parseChecks(checks map[string]string) (map[string]string, error) {
	if len(checks) > checksMaxRepos {
		return nil, fmt.Errorf("checks names %d repos, more than %d", len(checks), checksMaxRepos)
	}
	out := map[string]string{}
	for _, repo := range slices.Sorted(maps.Keys(checks)) {
		names, err := parseRepoList("checks", []string{repo})
		if err != nil {
			return nil, err
		}
		if err := checkCheckCommand(checks[repo]); err != nil {
			return nil, fmt.Errorf("checks %q: %w", repo, err)
		}
		out[names[0]] = strings.TrimSpace(checks[repo])
	}
	return out, nil
}

// checkCheckCommand checks a command of checks: one line of UTF-8, at most checkCommandMax bytes.
func checkCheckCommand(cmd string) error {
	cmd = strings.TrimSpace(cmd)
	switch {
	case cmd == "":
		return fmt.Errorf(`the command is empty: name one, or "%s"`, CheckOff)
	case len(cmd) > checkCommandMax || !utf8.ValidString(cmd) || strings.ContainsAny(cmd, "\x00\r\n"):
		return fmt.Errorf("the command must be one line of at most %d bytes", checkCommandMax)
	}
	return nil
}

func checkCheckParallel(n int) error {
	if n < 0 || n > checkParallelMax {
		return fmt.Errorf("check_parallel %d is not between 1 and %d (0 for %d)", n, checkParallelMax, CheckParallelDef)
	}
	return nil
}

// parseCheckTimeout reads check_timeout: a duration from 10s to 30m, DefaultCheckTimeout when empty.
func parseCheckTimeout(s string) (time.Duration, error) {
	if s == "" {
		return DefaultCheckTimeout, nil
	}
	d, err := time.ParseDuration(s)
	switch {
	case err != nil:
		return 0, fmt.Errorf(`check_timeout %q is not a duration such as "5m"`, s)
	case d < minCheckTimeout || d > maxCheckTimeout:
		return 0, fmt.Errorf("check_timeout %q is not between %s and %dm", s, minCheckTimeout, maxCheckTimeout/time.Minute)
	}
	return d, nil
}

// EffectiveChecks are the build check's commands by repo name in lower case: checks' own, then the
// ticket plugin's repos.<name>.build for the repos checks leaves out. LoadConfig refuses a checks
// parseChecks does not take; here it names none.
func (c *Config) EffectiveChecks() map[string]string {
	var plugin map[string]string
	if pc, _ := c.TicketPluginConfig(); pc != nil {
		plugin = pc.Checks
	}
	return mergeChecks(c.Checks, plugin)
}

// mergeChecks are own's commands, then plugin's for the repos own leaves out.
func mergeChecks(own, plugin map[string]string) map[string]string {
	out, err := parseChecks(own)
	if err != nil {
		out = map[string]string{}
	}
	for repo, cmd := range plugin {
		if _, ok := out[repo]; !ok {
			out[repo] = cmd
		}
	}
	return out
}

// EffectiveCheckParallel is how many groups of a Separate stack the build check runs at once.
func (c *Config) EffectiveCheckParallel() int {
	if c.CheckParallel < 1 || c.CheckParallel > checkParallelMax {
		return CheckParallelDef
	}
	return c.CheckParallel
}

// EffectiveCheckTimeout is how long one command of the build check runs before it is ended.
func (c *Config) EffectiveCheckTimeout() time.Duration {
	d, err := parseCheckTimeout(c.CheckTimeout)
	if err != nil {
		return DefaultCheckTimeout
	}
	return d
}
