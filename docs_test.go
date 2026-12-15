package main

import (
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// configuration.md quotes the built-in rounds that hand their protocol to the ticket operation's skill
// in the words Workbench types them, so that a skill's author knows what the skill is handed.
func TestDocsQuoteTheDeferredRounds(t *testing.T) {
	c := config.ExampleConfig(t)
	pr, err := c.PRFeedbackMessage("PROJ-123", 2, "<path>", "3 comments", "api#7 and web#9")
	if err != nil {
		t.Fatal(err)
	}
	doc := testkit.ReadText(t, "docs/configuration.md")
	for _, msg := range []string{
		config.DeferredReviewRound("/ticket:ticket", "PROJ-123", "2", "<path>", config.FeedbackAsk{}),
		config.DeferredReviewRound("/ticket:ticket", "PROJ-123", "2", "<path>", config.FeedbackAsk{Early: true}),
		pr,
	} {
		if !strings.Contains(doc, "`"+msg+"`") {
			t.Errorf("configuration.md does not quote %s", msg)
		}
	}
}

// configuration.md's summary of the built-in ticket prompt says what the prompt makes of the review
// effort's line, as the prompt's step 4 does.
func TestDocsSayWhatTheBuiltinTicketMakesOfAReviewEffort(t *testing.T) {
	doc := testkit.ReadText(t, "docs/configuration.md")
	_, summary, ok := strings.Cut(doc, "\n- **`ticket`**:")
	summary, _, _ = strings.Cut(summary, "\n")
	want := "a `" + config.ReviewLine("<level>") + "` line after the steps says how thoroughly to review the change before the hand-off"
	if !ok || !strings.Contains(summary, want) {
		t.Errorf("configuration.md's summary of the built-in ticket prompt does not say %q:\n%s", want, summary)
	}
}

// The README and its guides never send a contributor to `make hooks` without the deny-list it needs:
// its hook fails closed, and without one refuses every push.
func TestReadmeHooksNeedADenyList(t *testing.T) {
	guides, err := filepath.Glob("docs/guide/*.md")
	if err != nil || len(guides) == 0 {
		t.Fatalf("no guides in docs/guide: %v", err)
	}
	mentions := 0
	for _, file := range append([]string{"README.md"}, guides...) {
		for i, line := range strings.Split(testkit.ReadText(t, file), "\n") {
			if !strings.Contains(line, "make hooks") {
				continue
			}
			mentions++
			if !strings.Contains(line, "deny-list") {
				t.Errorf("%s:%d sends you to make hooks without naming the deny-list it needs: %s", file, i+1, line)
			}
		}
	}
	if mentions == 0 {
		t.Error("neither the README nor a guide says how to install the hooks: the check would pass on nothing")
	}
}

// make install checks the config and the profile with the new binary before it starts the service,
// and says the service runs only once systemd, or launchd on macOS, says so.
func TestMakeInstallChecksTheConfig(t *testing.T) {
	makefile := strings.Split(testkit.ReadText(t, "Makefile"), "\n")
	recipe := func(head string, body func(string) bool, end func(string) bool) (lines []string) {
		in := false
		for _, line := range makefile {
			switch {
			case strings.HasPrefix(line, head):
				in = true
			case in && body(line):
				lines = append(lines, line)
			case in && end(line):
				return lines
			}
		}
		return lines
	}
	at := func(lines []string, s string) int {
		return slices.IndexFunc(lines, func(l string) bool { return strings.Contains(l, s) })
	}
	install := recipe("install:", func(l string) bool { return strings.HasPrefix(l, "\t") }, func(string) bool { return true })
	check, start, running := at(install, "-check-config"), at(install, "$(START_SERVICE)"), at(install, "Workbench is running")
	if check < 0 || start < 0 || running < 0 || check > start || start > running {
		t.Errorf("make install's recipe checks the config at line %d, starts the service at %d and says it runs at %d:\n%s",
			check, start, running, strings.Join(install, "\n"))
	}
	starts := 0
	for i, line := range makefile {
		if line != "define START_SERVICE" {
			continue
		}
		starts++
		body := makefile[i+1:]
		body = body[:slices.Index(body, "endef")]
		restart, active := max(at(body, "systemctl --user restart workbench"), at(body, "launchctl kickstart -k")), max(at(body, "is-active"), at(body, "state = running"))
		if restart < 0 || active < restart {
			t.Errorf("START_SERVICE restarts at line %d and checks the service at %d:\n%s", restart, active, strings.Join(body, "\n"))
		}
	}
	if starts != 2 {
		t.Errorf("the Makefile defines START_SERVICE %d times, want 2: systemd's and launchd's", starts)
	}
}

// contracts.md tells a ticket tool's author that Workbench passes the tool none of its folders, which
// the tool's own settings name, and what of the ledger `space` records.
func TestContractsSayTheToolKeepsItsOwnSettings(t *testing.T) {
	doc := testkit.ReadText(t, "docs/contracts.md")
	runs := doc[strings.Index(doc, "### How Workbench runs it"):strings.Index(doc, "### The commands Workbench runs")]
	for _, want := range []string{"**With none of its settings.**", "`tickets_dir`", "`spaces_dir`", "`clones_dir`", "`docs_dir`"} {
		if !strings.Contains(runs, want) {
			t.Errorf("How Workbench runs it does not say %s", want)
		}
	}
	if !strings.Contains(doc, "records each repo's `branch` and `worktree` in the ticket's entry") {
		t.Error("the space command's row does not say it records each repo's branch and worktree")
	}
}
