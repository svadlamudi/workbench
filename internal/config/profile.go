package config

import (
	"cmp"
	"errors"
	"fmt"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
)

// The profile is the user's workflow as settings: the dev env and its lock, the Jira workflow and
// fields, the PR announcement, the examples, the operations (operations.go) and the texts (texts.go),
// which profile.json gives and config.json may override key by key (ReadSettings). This file holds
// the blocks among them, what they derive (the lanes' labels, the stage chips), the features they turn
// on, and GET /api/profile, which tells the page.

// ---- dev_env: the one shared dev environment and its lock

// DevEnvConfig is dev_env: the shared dev environment tickets deploy to, one at a time, under a lock
// its sessions take with the ticket tool, and the windows of the work they hold it for.
type DevEnvConfig struct {
	Name       string         `json:"name,omitempty"`        // names the lock files <name>.json, .lock and .queue, and every text about it
	Windows    []DevEnvWindow `json:"windows,omitempty"`     // the windows a session holds the lock in, the fallback last
	WaitCmd    string         `json:"wait_cmd,omitempty"`    // how a session waits for the lock: {cli} {key} {reason}
	RejoinCmd  string         `json:"rejoin_cmd,omitempty"`  // how a session takes up the lock handed to it: {cli} {key}
	ReleaseCmd string         `json:"release_cmd,omitempty"` // how a session gives the lock back: {cli} {key}
}

// DevEnvWindow is a window of the work a session holds the dev env's lock for, as the lock's reason
// names it: what a session is told to stop, redo and go on with ({env} and {key} filled in).
type DevEnvWindow struct {
	Match  string `json:"match"`  // in the lower-cased reason; "" is the fallback
	Reason string `json:"reason"` // the reason a session waits for the lock with again
	Stop   string `json:"stop"`
	Redo   string `json:"redo"`
	GoOn   string `json:"go_on"`
}

// The dev env's defaults, and the bounds of its settings.
var (
	defaultDevEnvWindow = DevEnvWindow{Stop: "Stop using {env} now.", Redo: "redo what you were doing on {env}.", GoOn: "go on with your work on {env}."}
	devEnvNameRe        = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)
)

const (
	defaultWaitCmd    = `{cli} lock {key} --wait forever[[ --reason "{reason}"]]`
	defaultRejoinCmd  = "{cli} lock {key}"
	defaultReleaseCmd = "{cli} unlock {key}"
	maxDevEnvWindows  = 8
	maxWindowText     = 500 // runes of a window's stop, redo and go_on
	maxReason         = 100 // runes of a window's reason
)

// devEnv is the dev env as the settings give it, its defaults filled in; nil when there is none, or no
// ticket tool to take its lock with.
func (c *Config) EffectiveDevEnv() *DevEnvConfig {
	env := c.DevEnv
	if env == nil && !c.sets("dev_env") {
		env = c.Defaults().DevEnv
	}
	if name, ok := c.pluginString("dev_env"); ok {
		env = nil
		if name != "" {
			env = &DevEnvConfig{Name: name}
		}
	}
	if env == nil || env.Name == "" || c.EffectiveTicketCLI() == "" {
		return nil
	}
	out := *env
	out.Windows = slices.Clone(env.Windows)
	if len(out.Windows) == 0 {
		out.Windows = []DevEnvWindow{defaultDevEnvWindow}
	}
	out.WaitCmd = cmp.Or(out.WaitCmd, defaultWaitCmd)
	out.RejoinCmd = cmp.Or(out.RejoinCmd, defaultRejoinCmd)
	out.ReleaseCmd = cmp.Or(out.ReleaseCmd, defaultReleaseCmd)
	return &out
}

// Window is the window a lock's reason names: the first whose match is in it, ignoring case, else the
// fallback.
func (e *DevEnvConfig) Window(reason string) DevEnvWindow {
	reason = strings.ToLower(reason)
	for _, w := range e.Windows {
		if w.Match != "" && strings.Contains(reason, w.Match) {
			return w
		}
	}
	return e.fallback()
}

// fallback is the window whose match is empty.
func (e *DevEnvConfig) fallback() DevEnvWindow {
	for _, w := range e.Windows {
		if w.Match == "" {
			return w
		}
	}
	return defaultDevEnvWindow
}

// Say fills a window's text: {env} the dev env's name, {key} the ticket's.
func (e *DevEnvConfig) Say(text, key string) string {
	return FillText(text, map[string]string{"env": e.Name, "key": key})
}

// WaitCommand is how a session waits for the lock: wait_cmd for cli (the ticket tool as it is named),
// the ticket and the reason.
func (e *DevEnvConfig) WaitCommand(cli, key, reason string) string {
	return FillText(e.WaitCmd, map[string]string{"cli": cli, "key": key, "reason": reason})
}

// RejoinCommand is how a session takes up the lock handed to it.
func (e *DevEnvConfig) RejoinCommand(cli, key string) string {
	return FillText(e.RejoinCmd, map[string]string{"cli": cli, "key": key})
}

// releaseCommand is how a session gives the lock back.
func (e *DevEnvConfig) releaseCommand(cli, key string) string {
	return FillText(e.ReleaseCmd, map[string]string{"cli": cli, "key": key})
}

// checkDevEnvName checks a dev env's name, which names the lock's files: dev_env.name, and the ticket
// plugin's.
func checkDevEnvName(name string) error {
	if !devEnvNameRe.MatchString(name) || name == "sessions" || name == "archive" || strings.HasPrefix(name, NoTicketPrefix) {
		return fmt.Errorf("dev_env.name %q is not a name such as dev (lower-case letters, digits, dashes and underscores, 32 at most; not sessions, archive or an %s key): it names the lock's files", name, NoTicketPrefix)
	}
	return nil
}

// checkDevEnv checks dev_env: a name of its lock files, its windows with one fallback, its commands'
// templates, and a ticket tool to take the lock with; every problem, joined.
func (c *Config) checkDevEnv() error {
	e := c.DevEnv
	if e == nil {
		return nil
	}
	var problems []error
	add := func(err error) { problems = append(problems, err) }
	switch {
	case e.Name != "" && checkDevEnvName(e.Name) != nil:
		add(checkDevEnvName(e.Name))
	case e.Name != "" && c.EffectiveTicketCLI() == "":
		add(errors.New("dev_env needs ticket_cli, which takes and gives back its lock: set it, or leave dev_env out"))
	}
	if len(e.Windows) > maxDevEnvWindows {
		add(fmt.Errorf("dev_env.windows holds %d windows, more than %d", len(e.Windows), maxDevEnvWindows))
	}
	fallbacks := 0
	for i, w := range e.Windows {
		at := fmt.Sprintf("dev_env.windows[%d]", i)
		if w.Match == "" {
			fallbacks++
		}
		if w.Match != strings.ToLower(w.Match) {
			add(fmt.Errorf("%s.match %q is not in lower case: it is looked for in the lower-cased reason", at, w.Match))
		}
		if err := checkReason(w.Reason); err != nil {
			add(fmt.Errorf("%s.reason: %w", at, err))
		}
		for _, f := range [][2]string{{"stop", w.Stop}, {"redo", w.Redo}, {"go_on", w.GoOn}} {
			if utf8.RuneCountInString(f[1]) > maxWindowText {
				add(fmt.Errorf("%s.%s is more than %d characters", at, f[0], maxWindowText))
			} else if err := CheckText(f[1], []string{"env", "key"}); err != nil {
				add(fmt.Errorf("%s.%s %q: %w", at, f[0], f[1], err))
			}
		}
	}
	if len(e.Windows) > 0 && fallbacks != 1 {
		add(fmt.Errorf(`dev_env.windows has %d windows whose match is "": exactly one is the fallback, for a reason no other matches`, fallbacks))
	}
	for _, t := range []struct {
		key, tpl string
		takes    []string
	}{{"wait_cmd", e.WaitCmd, []string{"cli", "key", "reason"}}, {"rejoin_cmd", e.RejoinCmd, []string{"cli", "key"}}, {"release_cmd", e.ReleaseCmd, []string{"cli", "key"}}} {
		if err := checkTemplate("dev_env."+t.key, t.tpl, maxWindowText, t.takes...); err != nil {
			add(err)
		}
	}
	return errors.Join(problems...)
}

// checkReason checks a lock's reason as a window gives it: a short phrase that goes in a command's
// double quotes as it is.
func checkReason(reason string) error {
	switch {
	case utf8.RuneCountInString(reason) > maxReason:
		return fmt.Errorf("%q is more than %d characters", reason, maxReason)
	case strings.ContainsAny(reason, "\"\\`$") || strings.ContainsFunc(reason, unicode.IsControl):
		return fmt.Errorf("%q holds a character a shell would read in double quotes", reason)
	}
	return nil
}

// ---- jira_workflow: the statuses a ticket's issue goes through

// JiraWorkflowConfig is jira_workflow: the Jira statuses Workbench moves a ticket's issue to, and the
// way forward it walks it along.
type JiraWorkflowConfig struct {
	StartStatus    string   `json:"start_status,omitempty"`   // where a start moves an issue
	ReopenStatuses []string `json:"reopen_statuses,omitzero"` // where Back to To Do moves one, the first offered of them; [] leaves it alone
	Path           []string `json:"path,omitempty"`           // the way forward, from the first status to merged_status
	ReviewStatus   string   `json:"review_status,omitempty"`  // where a move to in-review takes it; "" leaves Jira alone
	MergedStatus   string   `json:"merged_status,omitempty"`  // where a move to merged takes it; "" leaves Jira alone
	PastMerged     []string `json:"past_merged,omitempty"`    // the statuses past merged_status that are not done
	StagedStatus   string   `json:"staged_status,omitempty"`  // the one of past_merged that has a lane of its own
}

// The workflow's defaults where a jira_workflow block leaves them out.
const defaultStartStatus = "In Progress"

var defaultReopenStatuses = []string{"To Do"}

// The bounds of the workflow's settings.
const (
	maxStatus    = 100 // runes of a status's name
	minPath      = 2
	maxPath      = 8
	maxReopening = 8
)

// Workflow is the Jira workflow as the settings give it, its defaults filled in, and whether Jira is
// on, which the lanes' labels and the stage chips follow.
type Workflow struct {
	Start                  string   `json:"-"`
	Reopen, Path, Past     []string `json:"-"`
	Review, Merged, Staged string   `json:"-"`
	Jira                   bool     `json:"-"`
}

// EffectiveJiraWorkflow is jira_workflow, its defaults filled in.
func (c *Config) EffectiveJiraWorkflow() Workflow {
	b := c.JiraWorkflow
	if b == nil && !c.sets("jira_workflow") {
		b = c.Defaults().JiraWorkflow
	}
	if b == nil {
		b = &JiraWorkflowConfig{}
	}
	w := Workflow{Start: cmp.Or(b.StartStatus, defaultStartStatus), Reopen: slices.Clone(b.ReopenStatuses), Path: slices.Clone(b.Path),
		Past: slices.Clone(b.PastMerged), Review: b.ReviewStatus, Merged: b.MergedStatus, Staged: b.StagedStatus, Jira: c.JiraOn()}
	if b.ReopenStatuses == nil {
		w.Reopen = slices.Clone(defaultReopenStatuses)
	}
	return w
}

// ReopenStatus is the status Back to To Do names, the first it tries; "" when it leaves Jira alone.
func (w Workflow) ReopenStatus() string {
	if len(w.Reopen) == 0 {
		return ""
	}
	return w.Reopen[0]
}

// IsMerged reports the merged status, ignoring case and the spaces around.
func (w Workflow) IsMerged(name string) bool { return w.Merged != "" && SameStatus(w.Merged, name) }

// isStaged reports the staged status.
func (w Workflow) isStaged(name string) bool { return w.Staged != "" && SameStatus(w.Staged, name) }

// pastMerged reports a status past merged, by its name and category: one done, or one of past_merged.
func (w Workflow) pastMerged(name, category string) bool {
	return category == CategoryDone || slices.ContainsFunc(w.Past, func(s string) bool { return SameStatus(s, name) })
}

// inStep reports whether a finished ticket is in step with its issue's status: merged, past it, or done.
func (w Workflow) inStep(name, category string) bool {
	return w.IsMerged(name) || w.pastMerged(name, category)
}

// PathPlace is where a status stands on the way forward, -1 off it.
func (w Workflow) PathPlace(name string) int {
	return slices.IndexFunc(w.Path, func(s string) bool { return SameStatus(s, name) })
}

// MaxSteps is the most transitions a walk makes: from the way's first status to its last.
func (w Workflow) MaxSteps() int { return max(len(w.Path)-1, 0) }

// Goal is the Jira status a ticket's move to a ledger status walks its issue to: merged's and
// in-review's, when Jira is on and the workflow names them; "" for a move that leaves Jira alone.
func (w Workflow) Goal(status string) string {
	switch {
	case !w.Jira:
		return ""
	case status == keys.StatusMerged:
		return w.Merged
	case status == keys.StatusInReview:
		return w.Review
	}
	return ""
}

// laneNames are the board's lanes of Workbench's own, by id; LaneName derives the others.
var laneNames = map[string]string{"sessions": "Sessions", "research": "Research", "implementing": "Implementing", "verifying": "Verifying",
	"awaiting-review": "Awaiting review", "done": "Done", "parked": "Parked"}

// LaneName is a lane's label: the to-do lane is named as the first reopen status while Jira is on,
// in-review, merged and the staged lane as their statuses; "" for the staged lane without one.
func (w Workflow) LaneName(id string) string {
	switch id {
	case keys.StatusTodo:
		if w.Jira && len(w.Reopen) > 0 {
			return w.Reopen[0]
		}
		return "To Do"
	case keys.StatusInReview:
		return cmp.Or(w.Review, "In review")
	case keys.StatusMerged:
		return cmp.Or(w.Merged, "Merged")
	case ledger.ColumnStaging:
		return w.Staged
	}
	return laneNames[id]
}

// laneStage is a stage chip of the Board: its slot, its name and short name, and the lanes it counts.
type laneStage struct {
	ID    string   `json:"id"`
	Name  string   `json:"name"`
	Short string   `json:"short"`
	Lanes []string `json:"lanes"`
}

// Stages are the Board's stage chips, named as the workflow names its statuses, each only when its
// status is set: none while Jira is off or fewer than two would show.
func (w Workflow) Stages() []laneStage {
	out := []laneStage{}
	if !w.Jira {
		return out
	}
	add := func(id, name string, lanes ...string) {
		if words := strings.Fields(name); len(words) > 0 {
			out = append(out, laneStage{ID: id, Name: name, Short: words[len(words)-1], Lanes: lanes})
		}
	}
	add("progress", w.Start, keys.StatusResearch, keys.StatusImplementing, keys.StatusVerifying, keys.StatusAwaitingReview)
	add("review", w.Review, keys.StatusInReview)
	add("deploy", w.Merged, keys.StatusMerged)
	add("staging", w.Staged, ledger.ColumnStaging)
	if len(out) < 2 {
		return []laneStage{}
	}
	return out
}

// check checks a jira_workflow block: statuses of a name each, and a way forward that ends at the
// merged status and holds the review status before it, which a walk needs.
func (b *JiraWorkflowConfig) check() error {
	if b == nil {
		return nil
	}
	for _, s := range append([]string{b.StartStatus, b.ReviewStatus, b.MergedStatus, b.StagedStatus}, slices.Concat(b.ReopenStatuses, b.Path, b.PastMerged)...) {
		if err := checkStatus(s); err != nil {
			return fmt.Errorf("jira_workflow: %w", err)
		}
	}
	on := func(list []string, s string) int {
		return slices.IndexFunc(list, func(x string) bool { return SameStatus(x, s) })
	}
	switch {
	case slices.Contains(b.ReopenStatuses, "") || len(b.ReopenStatuses) > maxReopening:
		return fmt.Errorf("jira_workflow.reopen_statuses names %d statuses: from none to %d, each a status's name", len(b.ReopenStatuses), maxReopening)
	case len(b.Path) > 0 && b.ReviewStatus == "" && b.MergedStatus == "":
		return errors.New("jira_workflow.path is set, but neither review_status nor merged_status: nothing would walk it; leave it out or set them")
	case (b.ReviewStatus != "" || b.MergedStatus != "") && (len(b.Path) < minPath || len(b.Path) > maxPath):
		return fmt.Errorf("jira_workflow.path holds %d statuses: review_status and merged_status need the way forward, %d to %d statuses from the first to merged_status", len(b.Path), minPath, maxPath)
	case slices.ContainsFunc(b.Path, func(s string) bool { return on(b.Path, s) != slices.Index(b.Path, s) }):
		return errors.New("jira_workflow.path names a status twice")
	case b.MergedStatus != "" && !SameStatus(b.Path[len(b.Path)-1], b.MergedStatus):
		return fmt.Errorf("jira_workflow.path ends at %q, not at merged_status %q", b.Path[len(b.Path)-1], b.MergedStatus)
	case b.ReviewStatus != "" && on(b.Path, b.ReviewStatus) < 0:
		return fmt.Errorf("jira_workflow.review_status %q is not on jira_workflow.path", b.ReviewStatus)
	case b.ReviewStatus != "" && b.MergedStatus != "" && on(b.Path, b.ReviewStatus) >= on(b.Path, b.MergedStatus):
		return fmt.Errorf("jira_workflow.review_status %q is not before merged_status %q on the path", b.ReviewStatus, b.MergedStatus)
	case len(b.PastMerged) > 0 && b.MergedStatus == "":
		return errors.New("jira_workflow.past_merged needs merged_status: past it is what it names")
	case slices.ContainsFunc(b.PastMerged, func(s string) bool { return on(b.Path, s) >= 0 }):
		return errors.New("jira_workflow.past_merged names a status of the path: they are past merged_status")
	case b.StagedStatus != "" && b.MergedStatus == "":
		return errors.New("jira_workflow.staged_status needs merged_status")
	case b.StagedStatus != "" && on(b.PastMerged, b.StagedStatus) < 0:
		return fmt.Errorf("jira_workflow.staged_status %q is not one of past_merged", b.StagedStatus)
	}
	return nil
}

// checkStatus checks a status's name as jira_workflow gives one: "" for a status left out, else a
// name that goes in a JQL string as it is.
func checkStatus(s string) error {
	switch {
	case s == "":
		return nil
	case utf8.RuneCountInString(s) > maxStatus || strings.TrimSpace(s) == "":
		return fmt.Errorf("%q is not a status's name of 1 to %d characters", s, maxStatus)
	case strings.ContainsAny(s, "\"\\") || strings.ContainsFunc(s, unicode.IsControl):
		return fmt.Errorf("the status %q holds a quote, a backslash or a control character", s)
	}
	return nil
}

// ---- jira_fields: the field IDs Jira Cloud numbers per site

// JiraFieldsConfig is jira_fields: the Team field, which a start and Assign to me read and set, and
// the Epic Link field of a company-managed project's hierarchy; "" leaves either alone.
type JiraFieldsConfig struct {
	Team     string `json:"team,omitempty"`
	EpicLink string `json:"epic_link,omitempty"`
}

// CustomFieldRe is a Jira custom field's ID.
var CustomFieldRe = regexp.MustCompile(`^customfield_[0-9]{1,12}$`)

// EffectiveJiraFields is jira_fields.
func (c *Config) EffectiveJiraFields() JiraFieldsConfig {
	if c.JiraFields != nil {
		return *c.JiraFields
	}
	if c.sets("jira_fields") {
		return JiraFieldsConfig{}
	}
	return c.Defaults().JiraFields
}

// check checks a jira_fields block: custom field IDs.
func (f *JiraFieldsConfig) check() error {
	if f == nil {
		return nil
	}
	for _, field := range [][2]string{{"team", f.Team}, {"epic_link", f.EpicLink}} {
		if field[1] != "" && !CustomFieldRe.MatchString(field[1]) {
			return fmt.Errorf("jira_fields.%s %q is not a custom field's ID such as customfield_12345", field[0], field[1])
		}
	}
	return nil
}

// ---- pr_announce: the message that announces a ticket's PRs

// prAnnounceConfig is pr_announce: the PRs tab's button that copies a message naming a ticket's PRs,
// in the order they merge in, and its wording.
type prAnnounceConfig struct {
	Label  string            `json:"label,omitempty"`  // the button
	Tip    string            `json:"tip,omitempty"`    // its tooltip, before the message
	Copied string            `json:"copied,omitempty"` // the toast: {links}, {key}
	Header string            `json:"header,omitempty"` // the first line: {key}, {title}
	Line   string            `json:"line,omitempty"`   // a PR's line: {repo}, {Repo}, {url}
	Order  []string          `json:"order,omitempty"`  // the repos first, in this order
	Last   []string          `json:"last,omitempty"`   // the repos last, in this order
	Names  map[string]string `json:"names,omitempty"`  // a repo's name to show, {Repo}
}

// defaultPRAnnounce is the announcement's wording where pr_announce leaves it out.
var defaultPRAnnounce = prAnnounceConfig{Label: "Copy PR list", Tip: "Copy the PR links:", Copied: "{links} of {key}", Header: "{key}:[[ {title}]]", Line: "{repo}: {url}"}

// The bounds of the announcement's settings, in runes.
const (
	maxAnnounceText = 200
	maxRepoName     = 64
)

// EffectivePRAnnounce is pr_announce, its wording's defaults filled in and its repos in lower case, once each.
func (c *Config) EffectivePRAnnounce() prAnnounceConfig {
	p := c.PRAnnounce
	if p == nil && !c.sets("pr_announce") {
		p = c.Defaults().PRAnnounce
	}
	if p == nil {
		p = &prAnnounceConfig{}
	}
	d := defaultPRAnnounce
	out := prAnnounceConfig{Label: cmp.Or(p.Label, d.Label), Tip: cmp.Or(p.Tip, d.Tip), Copied: cmp.Or(p.Copied, d.Copied), Header: cmp.Or(p.Header, d.Header),
		Line: cmp.Or(p.Line, d.Line), Names: map[string]string{}}
	out.Order, _ = parseRepoList("pr_announce.order", p.Order)
	out.Last, _ = parseRepoList("pr_announce.last", p.Last)
	for repo, name := range p.Names {
		out.Names[strings.ToLower(repo)] = name
	}
	return out
}

// check checks a pr_announce block: short wording, templates of their placeholders, and repos' names.
func (p *prAnnounceConfig) check() error {
	if p == nil {
		return nil
	}
	for _, f := range [][2]string{{"label", p.Label}, {"tip", p.Tip}} {
		if utf8.RuneCountInString(f[1]) > maxAnnounceText {
			return fmt.Errorf("pr_announce.%s is more than %d characters", f[0], maxAnnounceText)
		}
	}
	for _, t := range []struct {
		key, tpl string
		takes    []string
	}{{"copied", p.Copied, []string{"links", "key"}}, {"header", p.Header, []string{"key", "title"}}, {"line", p.Line, []string{"repo", "Repo", "url"}}} {
		if err := checkTemplate("pr_announce."+t.key, t.tpl, maxTemplate, t.takes...); err != nil {
			return err
		}
	}
	if _, err := parseRepoList("pr_announce.order", p.Order); err != nil {
		return err
	}
	if _, err := parseRepoList("pr_announce.last", p.Last); err != nil {
		return err
	}
	for _, repo := range slices.Sorted(maps.Keys(p.Names)) {
		if _, err := parseRepoList("pr_announce.names", []string{repo}); err != nil {
			return err
		}
		if utf8.RuneCountInString(p.Names[repo]) > maxRepoName {
			return fmt.Errorf("pr_announce.names[%q] is more than %d characters", repo, maxRepoName)
		}
	}
	return nil
}

// ---- examples: what the prompts, errors and placeholders give as examples

// ExamplesConfig is examples: an issue key, a GitHub repo, files of a repo and a custom field, which
// the agents' prompts and the page's placeholders show.
type ExamplesConfig struct {
	IssueKey    string `json:"issue_key,omitempty"`
	Repo        string `json:"repo,omitempty"`        // OWNER/REPO
	File        string `json:"file,omitempty"`        // a file, its repo's folder first
	ReviewFile  string `json:"review_file,omitempty"` // a file a review opens, likewise
	CustomField string `json:"custom_field,omitempty"`
}

// DefaultExamples are the examples where examples leaves them out.
var DefaultExamples = ExamplesConfig{IssueKey: "PROJ-123", Repo: "acme/api", File: "api/server.go", ReviewFile: "api/server.go", CustomField: "customfield_12345"}

var (
	issueKeyRe    = regexp.MustCompile(`^[A-Z][A-Z0-9]+-[0-9]+$`)
	githubRepoRe  = regexp.MustCompile(`^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`)
	examplePathRe = regexp.MustCompile(`^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$`)
)

// examples are the examples, their defaults filled in.
func (c *Config) EffectiveExamples() ExamplesConfig {
	e := c.Examples
	if e == nil && !c.sets("examples") {
		e = c.Defaults().Examples
	}
	if e == nil {
		e = &ExamplesConfig{}
	}
	d := DefaultExamples
	return ExamplesConfig{IssueKey: cmp.Or(e.IssueKey, d.IssueKey), Repo: cmp.Or(e.Repo, d.Repo), File: cmp.Or(e.File, d.File),
		ReviewFile: cmp.Or(e.ReviewFile, d.ReviewFile), CustomField: cmp.Or(e.CustomField, d.CustomField)}
}

// Project is the example issue key's project.
func (e ExamplesConfig) Project() string {
	project, _, _ := strings.Cut(e.IssueKey, "-")
	return project
}

// RepoName is the example repo's name, without its owner.
func (e ExamplesConfig) RepoName() string { return e.Repo[strings.Index(e.Repo, "/")+1:] }

// check checks an examples block: a key, a repo, files and a field as each is spelled.
func (e *ExamplesConfig) check() error {
	if e == nil {
		return nil
	}
	for _, f := range []struct {
		key, value, like string
		re               *regexp.Regexp
	}{{"issue_key", e.IssueKey, "PROJ-123", issueKeyRe}, {"repo", e.Repo, "acme/api", githubRepoRe}, {"file", e.File, "api/server.go", examplePathRe},
		{"review_file", e.ReviewFile, "api/server.go", examplePathRe}, {"custom_field", e.CustomField, "customfield_12345", CustomFieldRe}} {
		if f.value != "" && (!f.re.MatchString(f.value) || slices.Contains(strings.Split(f.value, "/"), "..")) {
			return fmt.Errorf("examples.%s %q is not spelled as one, such as %s", f.key, f.value, f.like)
		}
	}
	return nil
}

// ---- slack: the tools of Claude Code that reach Slack

// SlackConfig is slack: the MCP tools of the user's Claude Code through which the review board reads a
// Slack message announcing PRs and reacts to it (reviewslack.go), as Workbench has no Slack API of its
// own; and the reactions it adds.
type SlackConfig struct {
	ReadTools []string `json:"read_tools,omitempty"` // the tools that read a message: a thread's, a channel's history
	ReactTool string   `json:"react_tool,omitempty"` // the tool that adds a reaction to a message; "" adds none
	Looking   string   `json:"looking,omitempty"`    // the reaction a message gets as its PRs come onto the board
	Commented string   `json:"commented,omitempty"`  // the reaction a review that commented on one of them adds
}

// The reactions' defaults, and the bounds of slack.
const (
	defaultSlackLooking   = "eyes"
	defaultSlackCommented = "memo"
	maxSlackReadTools     = 8
)

var (
	// slackToolRe is an MCP tool a restricted turn can reach: a plugin's, mcp__plugin_<plugin>_<server>__<tool>
	// (AgentMCPRule), or a claude.ai connector's, mcp__claude_ai_<connector>__<tool>.
	slackToolRe = regexp.MustCompile(`^mcp__(plugin|claude_ai)_[A-Za-z0-9_-]+__[A-Za-z0-9_.-]+$`)
	// slackEmojiRe is a reaction's name as Slack takes it, without its colons.
	slackEmojiRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_+'-]{0,63}$`)
)

// slack is slack as the settings give it, its reactions' defaults filled in; nil while it names no
// tool that reads a message, which keeps Add Slack PRs off.
func (c *Config) EffectiveSlack() *SlackConfig {
	if c.Slack == nil || len(c.Slack.ReadTools) == 0 {
		return nil
	}
	return &SlackConfig{ReadTools: slices.Clone(c.Slack.ReadTools), ReactTool: c.Slack.ReactTool,
		Looking: cmp.Or(c.Slack.Looking, defaultSlackLooking), Commented: cmp.Or(c.Slack.Commented, defaultSlackCommented)}
}

// Check checks a slack block: read tools, each once, and the reaction tool, each an MCP tool a turn
// reaches (slackToolRe), and the reactions' names.
func (s *SlackConfig) Check() error {
	if s == nil {
		return nil
	}
	if len(s.ReadTools) > maxSlackReadTools {
		return fmt.Errorf("slack.read_tools names %d tools, more than %d", len(s.ReadTools), maxSlackReadTools)
	}
	if len(s.ReadTools) == 0 && s.ReactTool != "" {
		return errors.New("slack.react_tool needs slack.read_tools, the tools that read the message it reacts to")
	}
	tools := map[string]bool{}
	for i, tool := range append(slices.Clone(s.ReadTools), s.ReactTool) {
		key := fmt.Sprintf("slack.read_tools[%d]", i)
		if i == len(s.ReadTools) {
			if tool == "" {
				break
			}
			key = "slack.react_tool"
		}
		switch {
		case !slackToolRe.MatchString(tool):
			return fmt.Errorf("%s %q is not an MCP tool of a plugin (mcp__plugin_<plugin>_<server>__<tool>) or of a claude.ai connector (mcp__claude_ai_<connector>__<tool>)", key, tool)
		case tools[tool]:
			return fmt.Errorf("%s %q is named twice", key, tool)
		}
		tools[tool] = true
	}
	for _, f := range [][2]string{{"looking", s.Looking}, {"commented", s.Commented}} {
		if f[1] != "" && !slackEmojiRe.MatchString(f[1]) {
			return fmt.Errorf("slack.%s %q is not a reaction's name as Slack spells it, without its colons, such as %s", f[0], f[1], defaultSlackLooking)
		}
	}
	return nil
}

// ---- the start probe's findings, and the features

// ToolsFound is what the start probe found on the login PATH: twg, and gh.
type ToolsFound struct {
	Twg, GH bool `json:"-"`
}

// JiraOn reports whether Workbench runs twg: twg_cli set; else, for a server started from a config
// file, unless the start probe found no twg on the login PATH. A server a test builds, of no config
// file, has Jira only with twg_cli.
func (c *Config) JiraOn() bool {
	return c.TwgCLI != "" || c.Path != "" && (c.Tools == nil || c.Tools.Twg)
}

// GithubOn reports whether Workbench runs gh: unless the start probe found none on the login PATH.
func (c *Config) GithubOn() bool { return c.Tools == nil || c.Tools.GH }

// ProfileFeatures are the features the page shows or hides by the settings (GET /api/profile).
type ProfileFeatures struct {
	Jira            bool `json:"jira"`
	GitHub          bool `json:"github"`
	TicketTool      bool `json:"ticketTool"`
	DevEnv          bool `json:"devEnv"`
	JiraMerge       bool `json:"jiraMerge"`
	JiraReview      bool `json:"jiraReview"`
	StagedLane      bool `json:"stagedLane"`
	JiraTeam        bool `json:"jiraTeam"`
	EpicLink        bool `json:"epicLink"`
	JiraREST        bool `json:"jiraRest"`
	Clones          bool `json:"clones"`
	AutoWalkthrough bool `json:"autoWalkthrough"`
	Slack           bool `json:"slack"`
}

// ---- GET /api/profile

// ProfileAnswer is what GET /api/profile answers: the settings the page words and gates itself by,
// never a secret.
type ProfileAnswer struct {
	Features        ProfileFeatures   `json:"features"`
	Shell           string            `json:"shell"`
	Tool            string            `json:"tool"`
	Dirs            profileDirs       `json:"dirs"`
	SpaceDocsFolder string            `json:"spaceDocsFolder"`
	DevEnv          *ProfileDevEnv    `json:"devEnv"`
	Jira            ProfileJira       `json:"jira"`
	Lanes           map[string]string `json:"lanes"`
	Stages          []laneStage       `json:"stages"`
	GranularRepos   []string          `json:"granularRepos"`
	Operations      map[string]OpInfo `json:"operations"`
	Previews        map[string]string `json:"previews"`
	PRAnnounce      PRAnnounceAnswer  `json:"prAnnounce"`
	Examples        map[string]string `json:"examples"`
	Texts           map[string]string `json:"texts"`
}

// PRAnnounceAnswer is the PR announcement as the page words it, each field there.
type PRAnnounceAnswer struct {
	Label  string            `json:"label"`
	Tip    string            `json:"tip"`
	Copied string            `json:"copied"`
	Header string            `json:"header"`
	Line   string            `json:"line"`
	Order  []string          `json:"order"`
	Last   []string          `json:"last"`
	Names  map[string]string `json:"names"`
}

// profileDirs are the folders the page names, each as a ~ path.
type profileDirs struct {
	Tickets   string   `json:"tickets"`
	Spaces    string   `json:"spaces"`
	Clones    string   `json:"clones"`
	Docs      string   `json:"docs"`
	DocsName  string   `json:"docsName"`  // the docs folder's own name, which a brief's path starts with
	DocsLabel string   `json:"docsLabel"` // "<repo>'s <rest>" for docs in a clone, else its path
	Artifacts []string `json:"artifacts"`
}

// ProfileDevEnv is the dev env as the page words its lock: its name, its commands' templates, and the
// lock's timings, which the ticket tool's protocol fixes.
type ProfileDevEnv struct {
	Name              string `json:"name"`
	WaitCmd           string `json:"waitCmd"`
	RejoinCmd         string `json:"rejoinCmd"`
	GrantIdleMinutes  int    `json:"grantIdleMinutes"`
	QueueGraceMinutes int    `json:"queueGraceMinutes"`
}

// ProfileJira is the Jira workflow as the page words it.
type ProfileJira struct {
	StartStatus  string   `json:"startStatus"`
	ReopenStatus string   `json:"reopenStatus"`
	ReviewStatus string   `json:"reviewStatus"`
	MergedStatus string   `json:"mergedStatus"`
	StagedStatus string   `json:"stagedStatus"`
	Path         []string `json:"path"`
	PastMerged   []string `json:"pastMerged"`
	TeamField    string   `json:"teamField"`
}

// ProfileDirs are the folders GET /api/profile names.
func (c *Config) ProfileDirs() profileDirs {
	docs := c.EffectiveDocsDir()
	d := profileDirs{Tickets: fsx.TildePath(c.EffectiveTicketsDir()), Spaces: fsx.TildePath(c.EffectiveSpacesDir()), Docs: fsx.TildePath(docs), DocsName: filepath.Base(docs),
		DocsLabel: fsx.TildePath(docs), Artifacts: []string{}}
	if clones := c.EffectiveClonesDir(); clones != "" {
		d.Clones = fsx.TildePath(clones)
		if rel, err := filepath.Rel(clones, docs); err == nil && filepath.IsLocal(rel) {
			if repo, rest, ok := strings.Cut(filepath.ToSlash(rel), "/"); ok {
				d.DocsLabel = repo + "'s " + rest
			}
		}
	}
	for _, dir := range c.EffectiveArtifactDirs() {
		d.Artifacts = append(d.Artifacts, fsx.TildePath(dir))
	}
	return d
}

// ---- -print-config and -check-config

// ConfigEntry is a setting as -print-config prints it: its value as Workbench uses it, and where it
// comes from: default, profile, config, or derived for a value of none's own.
type ConfigEntry struct {
	Value  any    `json:"value"`
	Source string `json:"source"`
}

// SecretShown is how -print-config shows a secret: "<set>", or "" for none.
func SecretShown(secret string) string {
	if secret == "" {
		return ""
	}
	return "<set>"
}

// TextOverrides are the texts the settings and the profile's texts folder replace, by ID.
func (c *Config) TextOverrides() map[string]string {
	out := map[string]string{}
	for id := range textIDs {
		if t := c.Text(id); t != textIDs[id].builtin {
			out[id] = t
		}
	}
	return out
}

// CheckProblems are what -check-config reports: every problem a start would stop at, each key of
// config.json no setting names, each setting config.json sets more than once, which a start only
// warns of, and a failing `ticket config` of the ticket plugin in use, which a start runs past.
func CheckProblems(path string) ([]string, error) {
	c, _, problems, err := ReadSettings(path)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, p := range problems {
		out = append(out, p.Error())
	}
	for _, key := range c.unknown {
		out = append(out, path+": "+unknownKeyProblem(key))
	}
	for _, twice := range c.twice {
		out = append(out, path+": "+twice+": keep one")
	}
	if p := TicketPluginConfigProblem(c); p != "" {
		out = append(out, p)
	}
	return out, nil
}

// SameStatus reports whether two names name the same Jira status: ignoring case, and the spaces
// around them.
func SameStatus(a, b string) bool {
	return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b))
}

// CleanupMarksDone reports whether the Board's Clean up marks a ticket done once it cleaned it up: a
// merged one, as the refresh's close-out marks one Done in Jira, but for one waiting for its release.
// A merged ticket whose issue the board last read in the staged lane's status, or past the workflow's
// merged status (pastMerged), Done in Jira say, is marked done, and so is one with no Jira status
// read, which waits for nothing; one whose issue is at the merged status, merged and waiting for a
// release, or short of it stays merged, in the merged lane, as the per-ticket Clean Up leaves a
// merged ticket, and the refresh closes it out once Jira has it done. A done one is done already.
func (w Workflow) CleanupMarksDone(t ledger.LedgerTicket) bool {
	j := t.JiraSync
	if t.Status != keys.StatusMerged {
		return false
	}
	return j == nil || j.Status == "" || w.isStaged(j.Status) || w.pastMerged(j.Status, j.Category) && !w.IsMerged(j.Status)
}

// MergeCandidate reports whether a refresh takes a ticket's issue to the workflow's merged status: a
// Jira ticket, never an nt- key, merged, whose issue the ledger last read short of there: on its way
// (the workflow's path), or, for one the board refresh just moved to merged (moved), in any status but
// one there or past it, or not read at all. A ticket whose note leaves its issue alone is none.
func (w Workflow) MergeCandidate(t ledger.LedgerTicket, moved bool, note MergeNote) bool {
	j := t.JiraSync
	switch {
	case t.Status != keys.StatusMerged || !keys.JiraKeyRe.MatchString(t.Key) || note.LeftAlone():
		return false
	case j == nil || j.Status == "":
		return moved
	case w.inStep(j.Status, j.Category):
		return false
	}
	return moved || w.PathPlace(j.Status) >= 0
}

// ReviewCandidate reports whether a refresh takes a ticket's issue to the workflow's review status: a
// Jira ticket, never an nt- key, in review, whose issue the ledger last read short of there, or not at
// all, that the board refresh just moved to in-review (moved), or whose last try failed. A ticket whose
// note leaves its issue alone is none, and so is every ticket of a workflow of no review status.
func (w Workflow) ReviewCandidate(t ledger.LedgerTicket, moved bool, note MergeNote) bool {
	goal, follows := w.WalkGoal(keys.StatusInReview)
	j := t.JiraSync
	switch {
	case !follows || t.Status != keys.StatusInReview || !keys.JiraKeyRe.MatchString(t.Key) || note.LeftAlone():
		return false
	case j != nil && j.Status != "" && goal.Reached(j.Status, j.Category):
		return false
	}
	return moved || note.Tries > 0
}

// WalkGoal is the goal a move of a ticket to status walks its issue to (WalkTo): for merged, the merged
// status, reached there or past it (inStep); for in-review, the review status, reached there, further
// along the path, or merged or past it; false for a status the workflow names no goal for.
func (w Workflow) WalkGoal(status string) (JiraGoal, bool) {
	switch {
	case status == keys.StatusMerged && w.Merged != "":
		return JiraGoal{w.Merged, w.inStep}, true
	case status == keys.StatusInReview && w.Review != "":
		return JiraGoal{w.Review, func(name, category string) bool {
			return w.PathPlace(name) >= w.PathPlace(w.Review) || w.inStep(name, category)
		}}, true
	}
	return JiraGoal{}, false
}

const CategoryDone = "done"

// NoTicketPrefix starts the key of work tracked with no Jira issue, nt-<slug>, as the ticket tool
// names it too. Its brief, <docs_dir>/<key>-brief.md, stands in for the issue.
const NoTicketPrefix = "nt-"
