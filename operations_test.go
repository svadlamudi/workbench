//go:build darwin || linux

package main

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// Each operation's value reads as a skill, a list of skills (approve's), a prompt file, an inline
// template or nothing; a value that is none of them right says what would do.
func TestParseOperation(t *testing.T) {
	for _, tc := range []struct {
		name string
		v    opValue
		want operation
	}{
		{"ticket", opValue{}, operation{}},
		{"ticket", opValue{Text: "/ticket"}, operation{skills: []string{"/ticket"}}},
		{"ticket", opValue{Text: "/team:ticket.v2"}, operation{skills: []string{"/team:ticket.v2"}}},
		{"ticket", opValue{Text: "/review {key} --strict"}, operation{tpl: "/review {key} --strict"}},
		{"ticket", opValue{Text: "Work on {key}."}, operation{tpl: "Work on {key}."}},
		{"pull_main", opValue{Text: "@prompts/pull-main.md"}, operation{file: "@prompts/pull-main.md"}},
		{"approve", opValue{Text: "/ship"}, operation{skills: []string{"/ship"}}},
		{"approve", opValue{Skills: []string{"/commit", "/draft-pr"}}, operation{skills: []string{"/commit", "/draft-pr"}}},
		{"board", opValue{Text: "/board"}, operation{skills: []string{"/board"}}},
		{"board", opValue{}, operation{}},
		{"ticket", opValue{Text: "/ticket "}, operation{skills: []string{"/ticket"}}},
		{"ticket", opValue{Text: " /ticket"}, operation{skills: []string{"/ticket"}}},
		{"ticket", opValue{Text: " "}, operation{}},
		{"pull_main", opValue{Text: "@prompts/x.md "}, operation{file: "@prompts/x.md"}},
		{"ticket", opValue{Text: " Work on {key}.\n"}, operation{tpl: "Work on {key}."}},
	} {
		if got, err := parseOperation(tc.name, tc.v); err != nil || !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s %+v: %+v, %v", tc.name, tc.v, got, err)
		}
	}
	for _, tc := range []struct {
		name string
		v    opValue
		want string
	}{
		{"ticket", opValue{Text: "/ticket!"}, `operations.ticket "/ticket!" is not a skill`},
		{"ticket", opValue{Text: "@other/ticket.md"}, "is not a prompt file such as @prompts/ticket.md"},
		{"ticket", opValue{Text: "@prompts/../x.md"}, "is not a prompt file"},
		{"ticket", opValue{Skills: []string{"/ticket"}}, "operations.ticket is a list, which only approve takes"},
		{"approve", opValue{Skills: []string{}}, "operations.approve lists 0 skills: 1 to 4"},
		{"approve", opValue{Skills: []string{"/a", "/b", "/c", "/d", "/e"}}, "lists 5 skills"},
		{"approve", opValue{Skills: []string{"/commit", "/commit"}}, `operations.approve "/commit" is not a skill such as /commit, once in the list`},
		{"approve", opValue{Skills: []string{"commit"}}, `"commit" is not a skill`},
		{"board", opValue{Text: "print the board of {key}"}, "only named to the agents, never typed"},
		{"board", opValue{Text: "@prompts/board.md"}, "only named to the agents"},
		{"ticket", opValue{Text: "Work on {kee}."}, "operations.ticket: {kee} is not a placeholder here"},
		{"approve", opValue{Text: "Approve {issue}"}, "{issue} is not a placeholder here"},
		{"pull_main", opValue{Text: "Pull {choices} [[for {key}"}, "[[ without its ]]"},
		{"pull_main", opValue{Text: strings.Repeat("x", maxOpMessage+1)}, "the prompt is 8.0 KiB, more than 8 KiB"},
		{"review_round", opValue{Text: "a\x00b"}, "NUL"},
	} {
		if _, err := parseOperation(tc.name, tc.v); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s %+v: %v, want %q", tc.name, tc.v, err, tc.want)
		}
	}
}

// A start checks the operations a file sets, prompt files and all.
func TestLoadConfig_Operations(t *testing.T) {
	path := writeConfigFile(t, `{"password":"pw","secret":"s"}`)
	profile := filepath.Join(filepath.Dir(path), "profile")
	writeFile(t, filepath.Join(profile, "prompts", "pull-main.md"), "Pull {choices} into {key}.")
	for ops, want := range map[string]string{
		`{"pull_main":"@prompts/pull-main.md","approve":["/commit","/draft-pr"],"board":"/board"}`: "",
		`{"pull_main":"@prompts/missing.md"}`:                                                      "no such file",
		`{"ticket":"@prompts/pull-main.md"}`:                                                       "{choices} is not a placeholder here",
		`{"approve":"@prompts/pull-main.md"}`:                                                      "{choices} is not a placeholder here",
		`{"ticket":"/ticket","approve":"/ticket {issue}"}`:                                         "operations.approve: {issue} is not a placeholder here",
		`{"board":"the board"}`:                                                                    "only named to the agents",
	} {
		writeProfile(t, path, `{"operations":`+ops+`}`)
		_, err := loadConfig(path)
		if want == "" && err != nil || want != "" && (err == nil || !strings.Contains(err.Error(), want)) {
			t.Errorf("%s: %v, want %q", ops, err, want)
		}
	}
	writeProfile(t, path, `{}`)
	if err := os.Symlink(filepath.Join(profile, "prompts", "pull-main.md"), filepath.Join(profile, "prompts", "link.md")); err != nil {
		t.Fatal(err)
	}
	writeFile(t, path, `{"password":"pw","secret":"s","operations":{"pull_main":"@prompts/link.md"}}`)
	if _, err := loadConfig(path); err == nil || !strings.Contains(err.Error(), "not a regular file") {
		t.Errorf("a prompt file that is a link: %v", err)
	}
	if err := os.Mkdir(filepath.Join(profile, "prompts", "folder.md"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeFile(t, path, `{"password":"pw","secret":"s","operations":{"pull_main":"@prompts/folder.md"}}`)
	if _, err := loadConfig(path); err == nil || !strings.Contains(err.Error(), "not a regular file") {
		t.Errorf("a prompt file that is a folder: %v", err)
	}
	writeFile(t, filepath.Join(profile, "prompts", "big.md"), strings.Repeat("x", maxOpMessage+1))
	writeFile(t, path, `{"password":"pw","secret":"s","operations":{"pull_main":"@prompts/big.md"}}`)
	if _, err := loadConfig(path); err == nil || !strings.Contains(err.Error(), "more than 8192") {
		t.Errorf("a prompt file too big: %v", err)
	}
}

// config.json's operations replace the profile's whole: an operation the profile set and config.json
// leaves out is the built-in.
func TestOperationsPrecedence(t *testing.T) {
	path := writeConfigFile(t, `{"password":"pw","secret":"s","operations":{"pull_main":"/pull"}}`)
	writeProfile(t, path, `{"operations":{"ticket":"/ticket","pull_main":"/pull-main"}}`)
	c, err := loadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	if ops := c.operations(); ops.ticket.skill() || !reflect.DeepEqual(ops.pullMain.skills, []string{"/pull"}) {
		t.Errorf("operations: %+v", ops)
	}
	generic := &config{builtin: &settingDefaults{Operations: operationsConfig{Ticket: opValue{Text: "/ticket"}}}}
	if !generic.operations().ticket.skill() {
		t.Error("the built-in defaults' operations are not used")
	}
	if (&config{builtin: generic.builtin, Operations: &operationsConfig{}}).operations().ticket.skill() {
		t.Error("an empty operations block leaves the built-in defaults' skills")
	}
}

// A prompt file is read each time its operation words a message: an edit since the last reaches the
// next, and one that breaks it fails that message, naming the file.
func TestPromptFileReadEachUse(t *testing.T) {
	path := writeConfigFile(t, `{"password":"pw","secret":"s","ticket_cli":"/bin/tix"}`)
	prompt := filepath.Join(filepath.Dir(path), "profile", "prompts", "pull-main.md")
	writeFile(t, prompt, "Pull {choices} into {key}.")
	writeProfile(t, path, `{"operations":{"pull_main":"@prompts/pull-main.md"}}`)
	c, err := loadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := c.pullMainMessage("PROJ-1", "api=rebase"); err != nil || got != "Pull api=rebase into PROJ-1." {
		t.Errorf("first: %q, %v", got, err)
	}
	writeFile(t, prompt, "Bring {key} up to date: {choices}")
	if got, err := c.pullMainMessage("PROJ-1", "api=rebase"); err != nil || got != "Bring PROJ-1 up to date: api=rebase" {
		t.Errorf("edited: %q, %v", got, err)
	}
	writeFile(t, prompt, "Bring {kee} up to date")
	if _, err := c.pullMainMessage("PROJ-1", "api=rebase"); err == nil || !strings.Contains(err.Error(), prompt) || !strings.Contains(err.Error(), "{kee}") {
		t.Errorf("broken: %v", err)
	}
	if previews := c.previews(); !strings.Contains(previews["pullMain"], "{kee}") {
		t.Errorf("the preview of a broken prompt: %q", previews["pullMain"])
	}
	os.Remove(prompt)
	if _, err := c.pullMainMessage("PROJ-1", "api=rebase"); err == nil || !strings.Contains(err.Error(), "operations.pull_main") {
		t.Errorf("gone: %v", err)
	}
}

// A message over its cap fails its action: 8 KiB, and 12 KiB for a ticket's first with its extra
// instructions.
func TestOperationCaps(t *testing.T) {
	c := bareConfig(t)
	c.Operations = &operationsConfig{Ticket: opValue{Text: "/ticket"}, PullMain: opValue{Text: "Pull {choices}"}}
	if _, err := c.pullMainMessage("PROJ-1", strings.Repeat("x", 9<<10)); err == nil || err.Error() != "operations.pull_main renders 9.0 KiB for PROJ-1, more than 8 KiB" {
		t.Errorf("a pull over 8 KiB: %v", err)
	}
	if _, err := c.ticketMessage("PROJ-1", "", strings.Repeat("e", 8<<10), "id"); err != nil {
		t.Errorf("8 KiB of extra instructions: %v", err)
	}
	if _, err := c.ticketMessage("PROJ-1", "", strings.Repeat("e", 12<<10), "id"); err == nil || !strings.Contains(err.Error(), "more than 12 KiB") {
		t.Errorf("12 KiB of extra instructions: %v", err)
	}
	c.Operations = nil
	if msg, err := c.ticketMessage("PROJ-1", "", "  Look at the export first.\n\nThen the totals.  ", "id"); err != nil ||
		!strings.HasSuffix(msg, "until I approve the work in a message here.\n\nLook at the export first.\n\nThen the totals.") {
		t.Errorf("the built-in and the extra: %q, %v", msg, err)
	}
}

// operationModes are the configurations the goldens render each message in: its skill, an inline
// template, the example profile's prompt file, the built-in alone, and the built-in that defers to the
// ticket operation's skill.
var operationModes = map[string]operationsConfig{
	"skill": {Ticket: opValue{Text: "/ticket"}, Approve: opValue{Skills: []string{"/commit", "/draft-pr"}}, ReviewRound: opValue{Text: "/review-round"},
		PRFeedback: opValue{Text: "/pr-feedback"}, PullMain: opValue{Text: "/pull-main"}},
	"inline": {
		Ticket:      opValue{Text: "Start {key}[[ (the issue {issue})]][[ from the brief {brief}]] in {space}[[ with `{ticket_cli} start {key} --session {session_id}`]]."},
		Approve:     opValue{Text: "Commit {key}'s work[[ as round {round}'s file {approval} says]][[, only {covers}]], never anything under {docs}[[ nor {local_files}]][[; push with {gh}]]."},
		ReviewRound: opValue{Text: "{read} and address every comment.[[ Leave {rest} alone.]][[ This round comes {before_handoff}.]][[ This round comes {after_handoff}: answer in {docs}/{key}-review.md.]]"},
		PRFeedback:  opValue{Text: "{key}: {comments} on {prs}, round {round}: read {path}.[[ Then `{ticket_cli} set {key} status awaiting-review`.]]"},
		PullMain:    opValue{Text: "Pull origin/main into {key}: {choices}.[[ Record the heads with {tool}.]]"},
	},
	"file": {Ticket: opValue{Text: "@prompts/ticket.md"}, Approve: opValue{Text: "@prompts/approve.md"}, ReviewRound: opValue{Text: "@prompts/review-round.md"},
		PRFeedback: opValue{Text: "@prompts/pr-feedback.md"}, PullMain: opValue{Text: "@prompts/pull-main.md"}},
	"builtin":  {},
	"deferred": {Ticket: opValue{Text: "/ticket"}},
}

// operationRenders are the cases a golden renders, each under its header: a Jira key and a no-ticket
// item's where the message differs by them.
var operationRenders = map[string][]struct {
	what   string
	render func(c *config) (string, error)
}{
	"ticket": {
		{"a Jira key", func(c *config) (string, error) {
			return c.ticketMessage("PROJ-1001", "", "", "11111111-2222-4333-8444-555555555555")
		}},
		{"a Jira key, extra instructions", func(c *config) (string, error) {
			return c.ticketMessage("PROJ-1001", "", "Look at the export first.", "11111111-2222-4333-8444-555555555555")
		}},
		{"a no-ticket item", func(c *config) (string, error) {
			return c.ticketMessage("nt-export-csv", "", "", "11111111-2222-4333-8444-555555555555")
		}},
		{"a Jira key, review effort light, extra instructions", func(c *config) (string, error) {
			return c.ticketMessage("PROJ-1001", "light", "Look at the export first.", "11111111-2222-4333-8444-555555555555")
		}},
		{"a no-ticket item, review effort max", func(c *config) (string, error) {
			return c.ticketMessage("nt-export-csv", "max", "", "11111111-2222-4333-8444-555555555555")
		}},
	},
	"approve": {
		{"everything, no file", func(c *config) (string, error) { return c.approvalMessage("PROJ-1001", 0, "", "") }},
		{"everything, no file, a no-ticket item", func(c *config) (string, error) { return c.approvalMessage("nt-export-csv", 0, "", "") }},
		{"everything, round 3", func(c *config) (string, error) { return c.approvalMessage("PROJ-1001", 3, goldenApproval(c), "") }},
		{"in part, round 3", func(c *config) (string, error) {
			return c.approvalMessage("PROJ-1001", 3, goldenApproval(c), "api and the plan")
		}},
	},
	"review_round": {
		{"after the hand-off", func(c *config) (string, error) {
			return c.reviewRoundMessage("PROJ-1001", 2, goldenFeedback(c), feedbackAsk{})
		}},
		{"after the hand-off, covers and rest", func(c *config) (string, error) {
			return c.reviewRoundMessage("PROJ-1001", 2, goldenFeedback(c), feedbackAsk{Covers: "api", Rest: "web (2 files)"})
		}},
		{"after the hand-off, carries", func(c *config) (string, error) {
			return c.reviewRoundMessage("PROJ-1001", 2, goldenFeedback(c), feedbackAsk{Carries: "the plan and the hand-off"})
		}},
		{"before the hand-off", func(c *config) (string, error) {
			return c.reviewRoundMessage("PROJ-1001", 2, goldenFeedback(c), feedbackAsk{Early: true})
		}},
		{"before the hand-off, rest", func(c *config) (string, error) {
			return c.reviewRoundMessage("PROJ-1001", 2, goldenFeedback(c), feedbackAsk{Covers: "the plan", Rest: "api and web", Early: true})
		}},
	},
	"pr_feedback": {
		{"one PR", func(c *config) (string, error) {
			return c.prFeedbackMessage("PROJ-1001", 4, goldenFeedback(c), "1 comment", "api#7")
		}},
		{"two PRs", func(c *config) (string, error) {
			return c.prFeedbackMessage("PROJ-1001", 4, goldenFeedback(c), "3 comments", "api#7 and web#9")
		}},
	},
	"pull_main": {
		{"three repos", func(c *config) (string, error) {
			return c.pullMainMessage("PROJ-1001", "api=rebase,push web=merge worker=skip")
		}},
		{"no repo", func(c *config) (string, error) { return c.pullMainMessage("PROJ-1001", "") }},
	},
}

func goldenApproval(c *config) string {
	return filepath.Join(c.spacesDir(), "PROJ-1001", c.spaceDocsFolder(), "PROJ-1001-approval-3.md")
}

func goldenFeedback(c *config) string {
	return filepath.Join(c.spacesDir(), "PROJ-1001", c.spaceDocsFolder(), "PROJ-1001-feedback-2.md")
}

// Every message, in each mode, renders as its golden testdata/operations/<message>.<mode>.<config>:
// on, the example profile with everything on; off, no profile and nothing on (no prompt file then).
func TestOperationGoldens(t *testing.T) {
	for _, setup := range []string{"on", "off"} {
		for mode, ops := range operationModes {
			if setup == "off" && mode == "file" {
				continue
			}
			for message, renders := range operationRenders {
				if mode == "deferred" && message != "review_round" && message != "pr_feedback" {
					continue
				}
				c := bareConfig(t)
				if setup == "on" {
					c = exampleConfig(t)
				}
				c.Operations = &ops
				var b strings.Builder
				for i, r := range renders {
					msg, err := r.render(c)
					if err != nil {
						t.Fatalf("%s %s %s %s: %v", message, mode, setup, r.what, err)
					}
					if i > 0 {
						b.WriteString("\n")
					}
					b.WriteString("# " + r.what + "\n" + msg + "\n")
				}
				checkGolden(t, filepath.Join("operations", message+"."+mode+"."+setup+".golden"), b.String())
			}
		}
	}
}

// A review effort other than auto is a line of the first message, after the ticket operation's
// message and a blank line, before the extra instructions: for a skill, a prompt and the built-in
// alike; a prompt whose fill places {review}, auto for none, takes no line, one whose {review} is in
// an optional segment the fill drops takes it. Auto adds nothing.
func TestTicketReviewEffort(t *testing.T) {
	c := exampleConfig(t)
	writeFile(t, filepath.Join(c.profileAt, "prompts", "ticket.md"), "Work on {key}, its review {review}.\n")
	const builtinEnd = "until a message approves the work."
	for _, tc := range []struct {
		op, review, extra, want string
	}{
		{"/ticket", "", "", "/ticket PROJ-1"},
		{"/ticket", "auto", "Be brief.", "/ticket PROJ-1\n\nBe brief."},
		{"/ticket", "light", "", "/ticket PROJ-1\n\nReview effort: light"},
		{"/ticket", "medium", "Be brief.", "/ticket PROJ-1\n\nReview effort: medium\n\nBe brief."},
		{"Start {key}.", "high", "Be brief.", "Start PROJ-1.\n\nReview effort: high\n\nBe brief."},
		{"Start {key}.", "auto", "", "Start PROJ-1."},
		{"Start {key}, review {review}.", "max", "Be brief.", "Start PROJ-1, review max.\n\nBe brief."},
		{"Start {key}, review {review}.", "", "", "Start PROJ-1, review auto."},
		{"Start {key}.[[ Review {review}.]]", "light", "", "Start PROJ-1. Review light."},
		{"@prompts/ticket.md", "medium", "", "Work on PROJ-1, its review medium."},
		{"", "max", "Be brief.", builtinEnd + "\n\nReview effort: max\n\nBe brief."},
		{"", "", "", builtinEnd},
	} {
		c.Operations = &operationsConfig{Ticket: opValue{Text: tc.op}}
		got, err := c.ticketMessage("PROJ-1", tc.review, tc.extra, "id")
		if err != nil || (tc.op == "" && !strings.HasSuffix(got, tc.want)) || (tc.op != "" && got != tc.want) {
			t.Errorf("%q, review %q, extra %q: %q, %v; want %q", tc.op, tc.review, tc.extra, got, err, tc.want)
		}
	}
	// {review} in an optional segment the fill drops, another of its placeholders having no value
	// ({issue} of a no-ticket item, {brief} of a Jira ticket), places nothing: the line says the level.
	for key, tpl := range map[string]string{
		"nt-fix-the-copy": "Work on {key}.[[ Its Jira issue is {issue}; review effort {review}.]]",
		"PROJ-1":          "Work on {key}.[[ Its brief is {brief}; review effort {review}.]]",
	} {
		c.Operations = &operationsConfig{Ticket: opValue{Text: tpl}}
		if got, err := c.ticketMessage(key, "light", "", "id"); err != nil || got != "Work on "+key+".\n\nReview effort: light" {
			t.Errorf("%q for %s, review light: %q, %v", tpl, key, got, err)
		}
	}
	vars := map[string]string{"key": "PROJ-1", "review": "auto"}
	for tpl, want := range map[string]bool{"{review}": true, "a[[ {review}]]": true, "[[{key} {review}]]": true, "[[{issue} {review}]]": false,
		"{reviews} {key}": false, "[[ {review}": true, "": false} {
		if got := fillPlaces(tpl, "review", vars); got != want {
			t.Errorf("fillPlaces(%q) = %v", tpl, got)
		}
	}
}

// The built-in prompts say what a session without skills needs to know: the main clones, when it is
// to clear the plan's gate, the QA report's shape the Artifacts tab reads, and, without a ticket tool,
// that the approval is the user's message; a command they have the session run quotes its program as
// a shell reads it, where {ticket_cli} stays the path.
func TestBuiltinPromptWording(t *testing.T) {
	on := exampleConfig(t)
	on.Operations = &operationsConfig{}
	ticket, err := on.ticketMessage("PROJ-1", "", "", "id")
	if err != nil {
		t.Fatal(err)
	}
	round, err := on.reviewRoundMessage("PROJ-1", 2, "/f.md", feedbackAsk{})
	if err != nil {
		t.Fatal(err)
	}
	shape := "`# PROJ-1 QA <N>`, then the plain line (not bold) `Verdict: PASS`, `FAIL` or `UNVERIFIED` before any ## heading"
	for _, want := range []string{
		"2. Research the code it touches, in the main clones under /home/me/code, a folder per repo, then write the plan",
		", each <repo> the name of a clone under /home/me/code:",
		"after `/home/me/bin/tix set PROJ-1 next \"gate: <the questions, comma-separated>\"`, and clear the gate with `/home/me/bin/tix set PROJ-1 next \"\"` once I approve it.",
		"PROJ-1-qa-<N>.md, N one more than the last one, never changing an earlier one: the title " + shape,
		"`## Criteria` with the table `| ID | Criterion | Verdict | Evidence | Artifacts |`",
		"wait until a later message approves the work.",
		"until a message approves the work.",
		"Read your diff before you go on. A line `Review effort: <light, medium, high or max>` after these steps says how thoroughly to review the change " +
			"before you hand it off; without one, judge that by the change's risk.",
	} {
		if !strings.Contains(ticket, want) {
			t.Errorf("the ticket prompt lacks %q:\n%s", want, ticket)
		}
	}
	if !strings.Contains(round, "PROJ-1-qa-<N>.md: the title "+shape) {
		t.Errorf("the round lacks the QA report's shape:\n%s", round)
	}

	off := bareConfig(t)
	ticket, err = off.ticketMessage("PROJ-1", "", "", "id")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"2. Find the repos it touches (ask me where they are when the issue does not say) and research the code, then write the plan",
		"Commits, pushes and pull requests wait until I approve the work in a message here.",
		"open pull requests or write to Jira or GitHub until I approve the work in a message here.",
	} {
		if !strings.Contains(ticket, want) {
			t.Errorf("the ticket prompt without a tool lacks %q:\n%s", want, ticket)
		}
	}
	if strings.Contains(ticket, "gate") || strings.Contains(ticket, "a later message") {
		t.Errorf("the ticket prompt without a tool:\n%s", ticket)
	}
	early, err := off.reviewRoundMessage("PROJ-1", 2, "/f.md", feedbackAsk{Carries: "the plan", Early: true})
	if err != nil || !strings.HasPrefix(early, "PROJ-1 review feedback, round 2: read /f.md, with comments on the plan, a round that comes before the hand-off.") {
		t.Errorf("an early round of comments on the plan: %q, %v", early, err)
	}

	on.TicketCLI = "/home/me/My Tools/tix"
	ticket, err = on.ticketMessage("PROJ-1", "", "", "id")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"`'/home/me/My Tools/tix' set PROJ-1 status implementing`", "`'/home/me/My Tools/tix' space PROJ-1 <repo>…`",
		"`'/home/me/My Tools/tix' lock PROJ-1 --wait forever --reason \"deploy + test\"`", "`'/home/me/My Tools/tix' unlock PROJ-1`"} {
		if !strings.Contains(ticket, want) {
			t.Errorf("the ticket prompt lacks %q:\n%s", want, ticket)
		}
	}
	for name, msg := range map[string]func() (string, error){
		"approve":  func() (string, error) { return on.approvalMessage("PROJ-1", 0, "", "") },
		"pull":     func() (string, error) { return on.pullMainMessage("PROJ-1", "api=rebase") },
		"round":    func() (string, error) { return on.reviewRoundMessage("PROJ-1", 2, "/f.md", feedbackAsk{}) },
		"feedback": func() (string, error) { return on.prFeedbackMessage("PROJ-1", 2, "/f.md", "1 comment", "api#7") },
	} {
		if got, err := msg(); err != nil || !strings.Contains(got, "`'/home/me/My Tools/tix' ") || strings.Contains(got, "`/home/me/My Tools/tix") {
			t.Errorf("%s: %q, %v", name, got, err)
		}
	}
	on.Operations = &operationsConfig{Ticket: opValue{Text: "Run {ticket_cli} on {key}; wait with {lock_wait}."}}
	if got, err := on.ticketMessage("PROJ-1", "", "", "id"); err != nil || got != `Run /home/me/My Tools/tix on PROJ-1; wait with '/home/me/My Tools/tix' lock PROJ-1 --wait forever --reason "deploy + test".` {
		t.Errorf("a template: %q, %v", got, err)
	}
}

// With a skill for the ticket operation, the built-in round and PR feedback hand their protocol to its
// Review rounds, in the words it has always had; the partial approval names them too.
func TestBuiltinDefersToTheTicketSkill(t *testing.T) {
	c := bareConfig(t)
	c.Operations = &operationsConfig{Ticket: opValue{Text: "/ticket"}, Approve: opValue{Text: "/ship"}}
	round, _ := c.reviewRoundMessage("PROJ-1", 2, "/w/PROJ-1-feedback-2.md", feedbackAsk{Rest: "web"})
	early, _ := c.reviewRoundMessage("PROJ-1", 2, "/w/PROJ-1-feedback-2.md", feedbackAsk{Early: true})
	pr, _ := c.prFeedbackMessage("PROJ-1", 3, "/w/f.md", "2 comments", "api#1")
	part, _ := c.approvalMessage("PROJ-1", 4, "/w/a.md", "api")
	for got, want := range map[string]string{
		round: "PROJ-1 review feedback, round 2: read /w/PROJ-1-feedback-2.md and address every comment (research, implement, QA as /ticket does), keep the reviewer's own edits, then update the hand-off with a \"Review round 2\" section answering each comment and set the ticket awaiting-review again; the reviewer is still reviewing web: leave those files alone unless a fix here needs them, and say so in the hand-off.",
		early: "PROJ-1 review feedback, round 2: read /w/PROJ-1-feedback-2.md and address every comment as /ticket's Review rounds say for a round before the hand-off (in Phase 1: revise the plan and build nothing before the gate), keep the reviewer's own edits, then answer each comment in the hand-off's \"Review round 2\" section if it is written by then, else in your report of the round, and set the status as those Review rounds say.",
		pr:    "PROJ-1 review feedback, round 3 (from GitHub: 2 comments on api#1): read /w/f.md and address every comment in code (research, implement, QA as /ticket does), keep the reviewer's own edits, and write nothing to GitHub: no reply, comment, review, reaction, resolve, label, or PR title or body edit (not even the gh pr edit /ticket asks for), which the user does; then update the hand-off with a \"Review round 3\" section answering each comment and set the ticket awaiting-review again.",
		part:  "PROJ-1 has been approved in part, round 4 (covers api): read /w/a.md, then run /ship PROJ-1 for what it covers only, as /ticket's Review rounds say.",
	} {
		if got != want {
			t.Errorf("got\n%s\nwant\n%s", got, want)
		}
	}
}

// What the agents' prompts say of the operations: the ticket session, how approved work ships, the
// board's command, and the skills raw.
func TestOperationsForTheAgents(t *testing.T) {
	skills := (&config{builtin: &settingDefaults{}, Operations: &operationsConfig{Ticket: opValue{Text: "/ticket"}, Approve: opValue{Skills: []string{"/commit", "/draft-pr"}},
		PullMain: opValue{Text: "/pull-main"}, Board: opValue{Text: "/board"}}}).operations()
	one := (&config{builtin: &settingDefaults{}, Operations: &operationsConfig{Approve: opValue{Text: "/ship"}}}).operations()
	none := (&config{builtin: &settingDefaults{}}).operations()
	for got, want := range map[string]string{
		skills.ticketSession(): "/ticket KEY", skills.ship(): "/commit KEY and /draft-pr KEY commit and open draft PRs", skills.boardCmd(): " /board prints the board.",
		skills.ticketSkill() + "|" + skills.approveSkills() + "|" + skills.pullSkill() + "|" + skills.boardSkill(): "/ticket|/commit KEY and /draft-pr KEY|/pull-main|/board",
		one.ship(): "/ship KEY commits and opens draft PRs", none.ticketSession(): "the ticket prompt", none.ship(): "its session commits the work and opens draft PRs",
		none.boardCmd() + none.ticketSkill() + none.approveSkills() + none.pullSkill(): "",
		skills.pullChoices(): "/pull-main's arguments", none.pullChoices(): "the pull prompt's choices",
	} {
		if got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}

// GET /api/profile tells each operation's mode, skills and label, a built-in round the skill of the
// ticket operation it defers to, and the previews the page fills in.
func TestOperationsInfo(t *testing.T) {
	info := exampleConfig(t).operations().info()
	want := map[string]opInfo{
		"ticket":      {Mode: "skill", Skills: []string{"/ticket"}, Label: "/ticket"},
		"approve":     {Mode: "skill", Skills: []string{"/commit", "/draft-pr"}, Label: "/commit and /draft-pr"},
		"reviewRound": {Mode: "builtin", Skills: []string{}, Label: "the built-in review round prompt", DefersTo: "/ticket"},
		"prFeedback":  {Mode: "builtin", Skills: []string{}, Label: "the built-in PR feedback prompt", DefersTo: "/ticket"},
		"pullMain":    {Mode: "prompt", Skills: []string{}, Label: "the pull prompt", File: "prompts/pull-main.md"},
		"reviewPrs":   {Mode: "builtin", Skills: []string{}, Label: "the built-in reviewer prompt"},
		"board":       {Mode: "skill", Skills: []string{"/board"}, Label: "/board"},
	}
	if !reflect.DeepEqual(info, want) {
		t.Errorf("info %+v", info)
	}
	bare := bareConfig(t).operations().info()
	if bare["ticket"].Label != "the built-in ticket prompt" || bare["reviewRound"].DefersTo != "" || !reflect.DeepEqual(bare["board"], opInfo{Mode: "builtin", Skills: []string{}}) {
		t.Errorf("bare %+v", bare)
	}
	previews := exampleConfig(t).previews()
	for name, want := range map[string]string{
		"ticketStart": "/ticket {key}", "ticketStartNoTicket": "/ticket {key}",
		"ticketStartReview": "/ticket {key}\n\nReview effort: {review}", "ticketStartNoTicketReview": "/ticket {key}\n\nReview effort: {review}",
		"submit": "{key} has been reviewed and approved. Run /commit {key}, then /draft-pr {key}.",
	} {
		if previews[name] != want {
			t.Errorf("preview %s: %q, want %q", name, previews[name], want)
		}
	}
	if pull := previews["pullMain"]; !strings.HasPrefix(pull, "Bring {key}'s branches up to date with origin/main, each repo as chosen: {choices}.") ||
		!strings.Contains(pull, "never web/node_modules, go.work, go.work.sum or anything under /home/me/code/spaces/{key}/ticket-docs") ||
		!strings.Contains(pull, "with --force-with-lease --force-if-includes after a rebase or squash. Never push a repo without ,push, never create a branch on origin, and stop at a refused push.") ||
		!strings.Contains(pull, "Run the repo's quick checks") || !strings.Contains(pull, "\"Main pulled in\" section at the end of /home/me/code/spaces/{key}/ticket-docs/{key}-review.md") ||
		!strings.Contains(pull, "`/home/me/bin/tix repo {key} <repo> --commit <sha>`") {
		t.Errorf("preview pullMain: %q", pull)
	}
	bp := bareConfig(t).previews()
	if !strings.Contains(bp["ticketStart"], "It is the Jira issue {key}, which cannot be read from here") || !strings.Contains(bp["ticketStartNoTicket"], "/home/me/.local/share/workbench/docs/{key}-brief.md") ||
		!strings.Contains(bp["ticketStart"], "{key_lower}_before_<state>.png") || !strings.HasPrefix(bp["submit"], "{key} has been reviewed and approved.\n\n") {
		t.Errorf("the built-in previews: %q", bp)
	}
}

// -print-prompt prints each message an operation types, the values of each call as tokens.
func TestPrintPrompt(t *testing.T) {
	c := exampleConfig(t)
	got, err := c.printPrompt("ticket")
	if err != nil || got != "# ticket, a Jira key\n/ticket {key}\n\n# ticket, a Jira key, with a review effort\n/ticket {key}\n\nReview effort: {review}\n\n"+
		"# ticket, a no-ticket item\n/ticket {key}\n" {
		t.Errorf("ticket: %q, %v", got, err)
	}
	if got, err := c.printPrompt("board"); err != nil || got != "/board\n" {
		t.Errorf("board: %q, %v", got, err)
	}
	c.Operations = &operationsConfig{}
	got, err = c.printPrompt("approve")
	if err != nil || strings.Count(got, "\n# approve, ") != 2 || !strings.Contains(got, "{key} has been reviewed and approved, round {round}: read {approval} first.") ||
		!strings.Contains(got, "This approval covers {covers} only") {
		t.Errorf("approve: %q, %v", got, err)
	}
	got, err = c.printPrompt("review_round")
	if err != nil || !strings.Contains(got, "{key} review feedback, round {round} (covers {covers}): read {path}, with comments on {carries}, and address every comment:") ||
		!strings.Contains(got, "read {path}, with comments on {carries}, a round that comes before the hand-off.") || strings.Contains(got, ",,") {
		t.Errorf("review_round: %q, %v", got, err)
	}
	for _, op := range []string{"pr_feedback", "pull_main"} {
		if got, err := c.printPrompt(op); err != nil || !strings.HasPrefix(got, "# "+op+", ") {
			t.Errorf("%s: %q, %v", op, got, err)
		}
	}
	for _, op := range []string{"board", "commit"} {
		if _, err := c.printPrompt(op); err == nil {
			t.Errorf("%s printed", op)
		}
	}
}

// A message of more than a line reaches a live claude as one bracketed paste, without Enter; a pane
// that takes no paste gets nothing, and errNoPaste.
func TestPasteMessage(t *testing.T) {
	tm, _ := newTestTerminals(t, &config{})
	log := startDumper(t, tm, "msg-claude-1", "bp")
	msg := "PROJ-1 has been reviewed and approved.\n\n1. Commit\t\x1b[201~ it."
	if !asPaste(msg) || asPaste("one line") || !asPaste("one\tline") {
		t.Fatal("asPaste")
	}
	if err := pasteMessage(tm.tmux, "msg-claude-1", msg, tm.pasteRaw()); err != nil {
		t.Fatal(err)
	}
	want := "\x1b[200~PROJ-1 has been reviewed and approved.\n\n1. Commit\t[201~ it.\x1b[201~END"
	if got := typedThen(t, tm, "msg-claude-1", log, "END"); got != want {
		t.Errorf("the program read %q, want %q", got, want)
	}
	plain := startDumper(t, tm, "msg-sh-1", "nobp")
	if err := pasteMessage(tm.tmux, "msg-sh-1", msg, tm.pasteRaw()); !errors.Is(err, errNoPaste) {
		t.Errorf("a pane without bracketed paste: %v", err)
	}
	if got := typedThen(t, tm, "msg-sh-1", plain, "END"); got != "END" {
		t.Errorf("the program read %q, want only the sentinel", got)
	}
	if left := pasteBuffersLeft(t, tm); left != "" {
		t.Errorf("buffers left behind: %q", left)
	}
}
