package config

import (
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/textx"
)

// A template is the text a user writes for Workbench to fill in: a setting such as dev_env.wait_cmd,
// an operation's prompt, or a text that replaces a built-in one. {name} is a placeholder, filled with
// its value; [[ … ]] is an optional segment, kept without its brackets when every placeholder inside
// it has a value, and dropped whole otherwise. Nothing else is special, so {"action": …} is plain
// text. web/profile.js fills templates the same way, and testdata/texts/cases.json holds the cases
// both run.

// maxTemplate is the most a template or a text holds.
const maxTemplate = 64 << 10

var (
	placeholderAt = regexp.MustCompile(`^\{[A-Za-z][A-Za-z0-9_]*\}`)
	placeholderRe = regexp.MustCompile(`\{[A-Za-z][A-Za-z0-9_]*\}`)
)

// textPart is a piece of a template: text as it is, a placeholder's name, or an optional segment.
type textPart struct {
	text    string
	name    string
	segment []textPart
}

// parseText splits a template into its parts, or says what is wrong with its segments.
func parseText(tpl string) ([]textPart, error) {
	var parts, segment []textPart
	in := false
	var lit strings.Builder
	add := func(p textPart) {
		if in {
			segment = append(segment, p)
		} else {
			parts = append(parts, p)
		}
	}
	flush := func() {
		if lit.Len() > 0 {
			add(textPart{text: lit.String()})
			lit.Reset()
		}
	}
	for i := 0; i < len(tpl); {
		switch rest := tpl[i:]; {
		case strings.HasPrefix(rest, "[["):
			if in {
				return nil, errors.New("[[ inside an optional segment: segments do not nest")
			}
			flush()
			in, segment = true, nil
			i += 2
		case strings.HasPrefix(rest, "]]"):
			if !in {
				return nil, errors.New("]] without its [[")
			}
			flush()
			if !slices.ContainsFunc(segment, func(p textPart) bool { return p.name != "" }) {
				return nil, errors.New("an optional segment [[ … ]] without a placeholder")
			}
			in = false
			parts = append(parts, textPart{segment: segment})
			i += 2
		default:
			if name := placeholderAt.FindString(rest); name != "" {
				flush()
				add(textPart{name: name[1 : len(name)-1]})
				i += len(name)
				continue
			}
			lit.WriteByte(tpl[i])
			i++
		}
	}
	if in {
		return nil, errors.New("[[ without its ]]")
	}
	flush()
	return parts, nil
}

// FillText fills a template: each placeholder takes its value in vars, as it is and never read
// again, one missing taking nothing; an optional segment stays when all its placeholders have a value.
// The result is trimmed of white space at its ends. A template parseText refuses, which a checked one
// never is, has its placeholders filled and its brackets kept.
func FillText(tpl string, vars map[string]string) string {
	parts, err := parseText(tpl)
	if err != nil {
		return strings.TrimSpace(placeholderRe.ReplaceAllStringFunc(tpl, func(p string) string { return vars[p[1:len(p)-1]] }))
	}
	var b strings.Builder
	var emit func([]textPart)
	emit = func(parts []textPart) {
		for _, p := range parts {
			switch {
			case p.segment != nil:
				if segmentKept(p.segment, vars) {
					emit(p.segment)
				}
			case p.name != "":
				b.WriteString(vars[p.name])
			default:
				b.WriteString(p.text)
			}
		}
	}
	emit(parts)
	return strings.TrimSpace(b.String())
}

// segmentKept reports whether FillText keeps an optional segment, filled with vars: every placeholder
// in it has a value.
func segmentKept(segment []textPart, vars map[string]string) bool {
	return !slices.ContainsFunc(segment, func(p textPart) bool { return p.name != "" && vars[p.name] == "" })
}

// fillPlaces reports whether FillText, filling a template with vars, places the placeholder name:
// outside an optional segment, or in one it keeps.
func fillPlaces(tpl, name string, vars map[string]string) bool {
	parts, err := parseText(tpl)
	if err != nil {
		return strings.Contains(tpl, "{"+name+"}")
	}
	var places func([]textPart) bool
	places = func(parts []textPart) bool {
		return slices.ContainsFunc(parts, func(p textPart) bool {
			return p.name == name || p.segment != nil && segmentKept(p.segment, vars) && places(p.segment)
		})
	}
	return places(parts)
}

// CheckText checks a template: valid UTF-8 of at most maxTemplate bytes without NUL, segments as
// parseText takes them, and only the placeholders allowed.
func CheckText(tpl string, allowed []string) error {
	switch {
	case len(tpl) > maxTemplate:
		return fmt.Errorf("it is %d bytes, more than %d", len(tpl), maxTemplate)
	case !utf8.ValidString(tpl):
		return errors.New("it is not valid UTF-8")
	case strings.ContainsRune(tpl, 0):
		return errors.New("it holds a NUL")
	}
	parts, err := parseText(tpl)
	if err != nil {
		return err
	}
	var check func([]textPart) error
	check = func(parts []textPart) error {
		for _, p := range parts {
			if err := check(p.segment); err != nil {
				return err
			}
			if p.name != "" && !slices.Contains(allowed, p.name) {
				return fmt.Errorf("{%s} is not a placeholder here; it takes %s", p.name, placeholderList(allowed))
			}
		}
		return nil
	}
	return check(parts)
}

// placeholderList names the placeholders a template takes, as CheckText's errors do.
func placeholderList(names []string) string {
	if len(names) == 0 {
		return "none"
	}
	braced := make([]string, len(names))
	for i, n := range names {
		braced[i] = "{" + n + "}"
	}
	return textx.AndList(braced)
}

// ---- texts: the wording Workbench has a built-in for, which a user may replace

// textSpec is a text a user may replace, in the settings' texts or as <profile_dir>/texts/<id>.md:
// the placeholders a replacement takes, and the built-in, "" where code builds it.
type textSpec struct {
	placeholders []string
	builtin      string
}

// AgentTextPlaceholders are the values the agents' workflow texts take, as AgentFill fills them.
var AgentTextPlaceholders = []string{
	"fence", "ticket_cli", "agent_read", "tickets_dir", "spaces_dir", "docs_dir", "space_docs",
	"example_key", "example_project", "example_repo", "example_repo_name", "example_file", "example_review_file", "example_field",
	"ticket_reads", "ticket_reads_codex", "ticket_reads_workspace", "ticket_session", "dev_env_deploy", "dev_env_deploys", "ship", "board_cmd",
	"tool", "reopen_status", "start_status", "lanes_rules", "refresh_rules", "start_moves", "lane_todo", "set_status_rules", "ready_follow",
	"today_moves", "env", "merged_status", "review_status", "staged_status", "lane_review", "lane_merged", "lane_staged",
	"ticket_skill", "approve_skills", "pull_skill", "board_skill",
}

// textIDs are the texts a user may replace, by ID.
var textIDs = map[string]textSpec{
	"agent.workflow":           {placeholders: AgentTextPlaceholders},
	"agent.workspace_workflow": {placeholders: AgentTextPlaceholders},
	"ui.status_starting":       {builtin: "Not in the ledger yet: its session adds it once it runs"},
	"ui.status_exited":         {builtin: "Its session exited before it added the ticket to the ledger"},
	"ui.approve_partial_note":  {builtin: "The ticket stays in review until you approve Everything: its PRs stay drafts."},
	"ui.approve_finish_note":   {builtin: "Nothing else is left to approve: pick Everything instead to finish the review, which marks the PRs ready for review."},
	"ui.review_auto":           {builtin: "The session picks the review from the change's risk"},
	"ui.review_light":          {builtin: "The lightest review, for trivial changes such as copy or a colour"},
	"ui.review_medium":         {builtin: "A moderate review"},
	"ui.review_high":           {builtin: "A thorough review"},
	"ui.review_max":            {builtin: "The most thorough review"},
	"ui.plan_auto":             {builtin: "The session picks the planning depth from the change's risk"},
	"ui.plan_light":            {builtin: "A quick plan from one pass over the code"},
	"ui.plan_medium":           {builtin: "A plan with focused research"},
	"ui.plan_high":             {builtin: "Parallel research across the repos and a self-critique of the plan"},
	"ui.plan_max":              {builtin: "High, plus an independent audit of the plan before you see it"},
}

// UITexts are the texts the page shows, which GET /api/profile serves resolved: the review efforts'
// are the tips of New Ticket Session's Review stops, the plan efforts' those of its Plan stops.
var UITexts = []string{"ui.status_starting", "ui.status_exited", "ui.approve_partial_note", "ui.approve_finish_note",
	"ui.review_auto", "ui.review_light", "ui.review_medium", "ui.review_high", "ui.review_max",
	"ui.plan_auto", "ui.plan_light", "ui.plan_medium", "ui.plan_high", "ui.plan_max"}

// textsFolder is the folder of the profile whose <id>.md files replace texts.
const textsFolder = "texts"

// CheckTexts checks replacements of texts by ID, as the settings' texts give them or the profile's
// texts folder holds them: known IDs, each a template of its placeholders; every problem, joined.
func CheckTexts(replaced map[string]string) error {
	var problems []error
	for _, id := range slices.Sorted(maps.Keys(replaced)) {
		spec, ok := textIDs[id]
		if !ok {
			problems = append(problems, fmt.Errorf("%q is no text Workbench has: it has %s", id, strings.Join(slices.Sorted(maps.Keys(textIDs)), ", ")))
		} else if err := CheckText(replaced[id], spec.placeholders); err != nil {
			problems = append(problems, fmt.Errorf("texts[%q]: %w", id, err))
		}
	}
	return errors.Join(problems...)
}

// readTextFiles reads the profile's texts folder, dir/texts: the text of each <id>.md, by ID, nil
// for a folder that is not there.
func readTextFiles(dir string) (map[string]string, error) {
	folder := filepath.Join(dir, textsFolder)
	ents, err := os.ReadDir(folder)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, e := range ents {
		id, ok := strings.CutSuffix(e.Name(), ".md")
		if !ok || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		path := filepath.Join(folder, e.Name())
		data, err := readRegularFile(path, maxTemplate)
		if err != nil {
			return nil, err
		}
		out[id] = strings.TrimSpace(string(data))
	}
	return out, nil
}

// readRegularFile reads a file a user put in the profile, refusing a link, a folder, or one larger
// than max bytes.
func readRegularFile(path string, max int) ([]byte, error) {
	fi, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	switch {
	case !fi.Mode().IsRegular():
		return nil, fmt.Errorf("%s is not a regular file (a link or a folder is refused)", path)
	case fi.Size() > int64(max):
		return nil, fmt.Errorf("%s is %d bytes, more than %d", path, fi.Size(), max)
	}
	return os.ReadFile(path)
}

// Text is the wording of text id: its replacement in the texts a file sets, else in the profile's
// texts folder, else in the built-in defaults' texts, else its built-in, which is "" for one that
// code builds.
func (c *Config) Text(id string) string {
	set := c.Texts != nil || c.sets("texts")
	if t, ok := c.Texts[id]; ok {
		return t
	}
	if t, ok := c.textFiles[id]; ok {
		return t
	}
	if t, ok := c.Defaults().Texts[id]; ok && !set {
		return t
	}
	return textIDs[id].builtin
}
