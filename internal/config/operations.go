package config

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/textx"
)

// The operations are what Workbench asks a ticket's Claude session to do, in a message it types or
// starts the session with: start the ticket, act on an approval, address a review round or a round of
// PR feedback, pull in the latest main; and what a review space's reviewer is asked (review_prs). The settings' operations block gives each a skill (a slash
// command, typed with the ticket's key and what the message is about: a round's file, the repos'
// choices), a prompt template (inline, or a file of the profile's prompts folder, read each time it
// is used), or nothing, for Workbench's built-in prompt, which does the job without any skill: the
// steps with git, gh and the ticket tool, what to record, and when to stop. The board's command is
// only named to the agents.

// OpValue is an operation's value as a file sets it: a string (a skill, @prompts/<name>.md or a
// template), or a list of skills, which approve alone takes.
type OpValue struct {
	Text   string
	Skills []string // set for a list
}

func (v *OpValue) UnmarshalJSON(data []byte) error {
	if bytes.HasPrefix(bytes.TrimSpace(data), []byte("[")) {
		v.Text, v.Skills = "", []string{}
		return json.Unmarshal(data, &v.Skills)
	}
	v.Skills = nil
	return json.Unmarshal(data, &v.Text)
}

func (v OpValue) MarshalJSON() ([]byte, error) {
	if v.Skills != nil {
		return json.Marshal(v.Skills)
	}
	return json.Marshal(v.Text)
}

// OperationsConfig is operations, by name.
type OperationsConfig struct {
	Ticket      OpValue `json:"ticket,omitzero"`       // a ticket's first message
	Approve     OpValue `json:"approve,omitzero"`      // an approval: commit and open draft PRs
	ReviewRound OpValue `json:"review_round,omitzero"` // a review round of the ticket's work
	PRFeedback  OpValue `json:"pr_feedback,omitzero"`  // a round of the feedback its PRs got on GitHub
	PullMain    OpValue `json:"pull_main,omitzero"`    // Pull in latest main
	ReviewPRs   OpValue `json:"review_prs,omitzero"`   // Run reviewer: review a review space's pull requests
	Board       OpValue `json:"board,omitzero"`        // the command that prints the board, named to the agents
}

// operation is an operation as its value reads: skills, a prompt file or an inline template, or none
// of them for the built-in prompt.
type operation struct {
	skills []string
	file   string // @prompts/<name>.md
	tpl    string
}

func (o operation) skill() bool  { return len(o.skills) > 0 }
func (o operation) prompt() bool { return o.file != "" || o.tpl != "" }

// operations are the operations as the settings give them.
type operations struct {
	ticket, approve, reviewRound, prFeedback, pullMain, reviewPRs, board operation
}

var (
	// opSkillRe is a skill: a slash command.
	opSkillRe = regexp.MustCompile(`^/[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$`)
	// opFileRe is a prompt file's reference: a file of the profile's prompts folder.
	opFileRe = regexp.MustCompile(`^@prompts/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.md$`)
)

const (
	maxOpSkills    = 4
	MaxOpMessage   = 8 << 10  // a prompt template, and a message
	MaxTicketStart = 12 << 10 // a ticket's first message with its extra instructions
)

// opCommon are the placeholders every operation's template takes.
var opCommon = []string{"key", "key_lower", "space", "docs", "captures", "clones", "ticket_cli", "tool", "twg", "gh", "env", "walkthrough", "local_files", "granular"}

// opPlaceholders are the placeholders each operation's template takes; board takes no template.
var opPlaceholders = map[string][]string{
	"ticket":       slices.Concat(opCommon, []string{"issue", "brief", "session_id", "lock_wait", "lock_release", "review", "plan", "planner"}),
	"approve":      slices.Concat(opCommon, []string{"round", "approval", "covers"}),
	"review_round": slices.Concat(opCommon, []string{"read", "round", "path", "covers", "rest", "carries", "before_handoff", "after_handoff", "lock_wait", "lock_release"}),
	"pr_feedback":  slices.Concat(opCommon, []string{"round", "path", "comments", "prs"}),
	"pull_main":    slices.Concat(opCommon, []string{"choices"}),
	// review_prs runs in a review space, no ticket's: its space is the review space, and it takes none
	// of a ticket session's folders or tools
	"review_prs": {"key", "key_lower", "space", "urls", "prs", "dirs", "title", "gh", "twg", "drafts"},
}

// opNouns name each operation's prompt, as labels say it: "the ticket prompt".
var opNouns = map[string]string{"ticket": "ticket prompt", "approve": "approval prompt", "review_round": "review round prompt",
	"pr_feedback": "PR feedback prompt", "pull_main": "pull prompt", "review_prs": "reviewer prompt"}

// ParseOperation reads operation name's value, the white space around it left out: "" for the
// built-in, a list of skills (approve's alone), @prompts/<name>.md, a skill (a slash command without
// white space), or else a template.
func ParseOperation(name string, v OpValue) (operation, error) {
	if v.Skills != nil {
		switch {
		case name != "approve":
			return operation{}, fmt.Errorf("operations.%s is a list, which only approve takes: give one skill or a prompt", name)
		case len(v.Skills) == 0 || len(v.Skills) > maxOpSkills:
			return operation{}, fmt.Errorf("operations.approve lists %d skills: 1 to %d, run in order", len(v.Skills), maxOpSkills)
		}
		for i, s := range v.Skills {
			if !opSkillRe.MatchString(s) || slices.Index(v.Skills, s) != i {
				return operation{}, fmt.Errorf("operations.approve %q is not a skill such as /commit, once in the list", s)
			}
		}
		return operation{skills: slices.Clone(v.Skills)}, nil
	}
	t := strings.TrimSpace(v.Text)
	switch {
	case t == "":
		return operation{}, nil
	case strings.HasPrefix(t, "@"):
		if !opFileRe.MatchString(t) {
			return operation{}, fmt.Errorf("operations.%s %q is not a prompt file such as @prompts/%s.md", name, t, strings.ReplaceAll(name, "_", "-"))
		}
		if name == "board" {
			return operation{}, errBoardTyped
		}
		return operation{file: t}, nil
	case strings.HasPrefix(t, "/") && !strings.ContainsFunc(t, isSpace):
		if !opSkillRe.MatchString(t) {
			return operation{}, fmt.Errorf("operations.%s %q is not a skill such as /ticket (a slash, then letters, digits, colons, dots, dashes and underscores)", name, t)
		}
		return operation{skills: []string{t}}, nil
	case name == "board":
		return operation{}, errBoardTyped
	}
	if err := checkOpTemplate(name, t); err != nil {
		return operation{}, fmt.Errorf("operations.%s: %w", name, err)
	}
	return operation{tpl: t}, nil
}

var errBoardTyped = errors.New("operations.board is only named to the agents, never typed: give a skill or leave it out")

func isSpace(r rune) bool { return r == ' ' || r == '\t' || r == '\n' || r == '\r' }

// checkOpTemplate checks a template of operation name: of MaxOpMessage bytes at most, and of its
// placeholders.
func checkOpTemplate(name, tpl string) error {
	if len(tpl) > MaxOpMessage {
		return fmt.Errorf("the prompt is %s, more than %s", kib(len(tpl)), kib(MaxOpMessage))
	}
	return CheckText(tpl, opPlaceholders[name])
}

// kib is a size in KiB, as the caps' errors give it.
func kib(n int) string {
	if n%1024 == 0 {
		return strconv.Itoa(n/1024) + " KiB"
	}
	return strconv.FormatFloat(float64(n)/1024, 'f', 1, 64) + " KiB"
}

// opNames are the operations' names, in their order.
var opNames = []string{"ticket", "approve", "review_round", "pr_feedback", "pull_main", "review_prs", "board"}

// values are the block's values by operation name.
func (b *OperationsConfig) values() map[string]OpValue {
	return map[string]OpValue{"ticket": b.Ticket, "approve": b.Approve, "review_round": b.ReviewRound, "pr_feedback": b.PRFeedback,
		"pull_main": b.PullMain, "review_prs": b.ReviewPRs, "board": b.Board}
}

// operationsBlock is the operations block the settings give: the files', else the built-in default.
func (c *Config) operationsBlock() *OperationsConfig {
	switch {
	case c.Operations != nil:
		return c.Operations
	case c.sets("operations"):
		return &OperationsConfig{}
	}
	return &c.Defaults().Operations
}

// operations are the operations, an operation whose value is wrong (which a start refuses) taking
// the built-in.
func (c *Config) EffectiveOperations() operations {
	var ops operations
	set := map[string]*operation{"ticket": &ops.ticket, "approve": &ops.approve, "review_round": &ops.reviewRound, "pr_feedback": &ops.prFeedback,
		"pull_main": &ops.pullMain, "review_prs": &ops.reviewPRs, "board": &ops.board}
	for name, v := range c.operationsBlock().values() {
		if o, err := ParseOperation(name, v); err == nil {
			*set[name] = o
		}
	}
	return ops
}

// checkOperations checks the operations a file sets: each one's value, and its prompt file there;
// every problem, joined.
func (c *Config) checkOperations() error {
	if c.Operations == nil {
		return nil
	}
	values := c.Operations.values()
	var problems []error
	for _, name := range opNames {
		o, err := ParseOperation(name, values[name])
		if err == nil && o.file != "" {
			_, err = c.opTemplate(name, o)
		}
		if err != nil {
			problems = append(problems, err)
		}
	}
	return errors.Join(problems...)
}

// opTemplate is an operation's template: its inline one, or its prompt file read now, and checked as
// a start checks the settings.
func (c *Config) opTemplate(name string, o operation) (string, error) {
	if o.file == "" {
		return o.tpl, nil
	}
	dir := c.ProfileAt
	if dir == "" {
		return "", fmt.Errorf("operations.%s names %s, but there is no profile folder to hold it", name, o.file)
	}
	path := filepath.Join(dir, strings.TrimPrefix(o.file, "@"))
	data, err := readRegularFile(path, MaxOpMessage)
	if err != nil {
		return "", fmt.Errorf("operations.%s: %w", name, err)
	}
	tpl := strings.TrimSpace(string(data))
	if err := checkOpTemplate(name, tpl); err != nil {
		return "", fmt.Errorf("operations.%s: %s: %w", name, path, err)
	}
	return tpl, nil
}

// fillOp fills operation name's template, read now, with vars, the message capped at MaxOpMessage.
func (c *Config) fillOp(name, key string, o operation, vars map[string]string) (string, error) {
	tpl, err := c.opTemplate(name, o)
	if err != nil {
		return "", err
	}
	return capOp(name, key, FillText(tpl, vars), MaxOpMessage)
}

// capOp is a message no larger than max, else the error that fails its action.
func capOp(name, key, msg string, max int) (string, error) {
	if len(msg) > max {
		return "", fmt.Errorf("operations.%s renders %s for %s, more than %s", name, kib(len(msg)), key, kib(max))
	}
	return msg, nil
}

// ---- the values a message is made of

// opKey is the ticket a message is for: its key, in lower case too, and whether it is a no-ticket
// item's. A preview's key is a token the page fills in (previewKey).
type opKey struct {
	key, lower string
	noTicket   bool
}

func KeyOf(key string) opKey {
	return opKey{key: key, lower: strings.ToLower(key), noTicket: keys.IsNoTicketKey(key)}
}

// previewKey is the key of a preview: tokens the page fills in.
func previewKey(noTicket bool) opKey {
	return opKey{key: "{key}", lower: "{key_lower}", noTicket: noTicket}
}

// opEnv is what the messages say of the config, for one ticket.
type opEnv struct {
	k                        opKey
	cli, tool, twg, gh       string // "" without a ticket tool, Jira or GitHub
	cliWord, twgWord         string // cli and twg as the first word of a command a shell runs (shellWord)
	space, docs, captures    string
	clones                   string // clones_dir, the folder of the main clones, "" without one
	env                      string // the dev env's name, "" without one
	lockWait, lockRelease    string // how a session waits for the dev env's lock and gives it back
	walk                     string // how a session writes the walkthrough of its changes, "" when unknown
	workbench                string // how a session runs the running workbench, `workbench` when its path is unknown
	localFiles, smallCommits []string
}

// OpEnvOf is what the messages for ticket k say of the config.
func (c *Config) OpEnvOf(k opKey) opEnv {
	space := filepath.Join(c.EffectiveSpacesDir(), k.key)
	docs := filepath.Join(space, c.EffectiveSpaceDocsFolder())
	e := opEnv{k: k, cli: c.EffectiveTicketCLI(), tool: c.ToolName(), space: space, docs: docs, captures: filepath.Join(docs, SpaceCapturesFolder),
		clones: c.EffectiveClonesDir(), walk: c.walkthroughCommand(k.key), workbench: cmp.Or(c.WorkbenchCommand(), "workbench"), localFiles: c.EffectiveSpaceLocalFiles(),
		smallCommits: c.EffectiveGranularRepos()}
	if c.GithubOn() {
		e.gh = "gh"
	}
	if c.JiraOn() && !k.noTicket {
		e.twg = c.EffectiveTwgCLI()
	}
	e.cliWord, e.twgWord = commandWord(e.cli), commandWord(e.twg)
	if env := c.EffectiveDevEnv(); env != nil {
		e.env = env.Name
		e.lockWait = env.WaitCommand(e.cliWord, k.key, env.fallback().Reason)
		e.lockRelease = env.releaseCommand(e.cliWord, k.key)
	}
	return e
}

// commandWord is a program's path as the first word of a command a session runs: as a shell reads it
// (shellWord), "" for none.
func commandWord(path string) string {
	if path == "" {
		return ""
	}
	return shellWord(path)
}

// vars are the values every operation's template takes, with more given as name, value pairs.
func (e opEnv) vars(more ...string) map[string]string {
	v := map[string]string{"key": e.k.key, "key_lower": e.k.lower, "space": e.space, "docs": e.docs, "captures": e.captures, "clones": e.clones, "ticket_cli": e.cli,
		"tool": e.tool, "twg": e.twg, "gh": e.gh, "env": e.env, "walkthrough": e.walk, "local_files": strings.Join(e.localFiles, ", "),
		"granular": strings.Join(e.smallCommits, ", ")}
	for i := 0; i+1 < len(more); i += 2 {
		v[more[i]] = more[i+1]
	}
	return v
}

// walkthroughCommand is how a ticket's session writes the walkthrough of its changes, waiting for it:
// `workbench walkthrough KEY` as WorkbenchCommand runs it; "" when the binary is not known.
func (c *Config) walkthroughCommand(key string) string {
	if wb := c.WorkbenchCommand(); wb != "" {
		return wb + " walkthrough " + key + " --wait --timeout 9m"
	}
	return ""
}

// WorkbenchCommand is how a session runs the running binary, the first words of its commands: its
// path, with the config's path when it is not the default one; "" when the binary is not known.
func (c *Config) WorkbenchCommand() string {
	if c.Binary == "" {
		return ""
	}
	cmd := shellWord(c.Binary)
	if path, err := filepath.Abs(c.Path); err == nil && c.Path != "" && path != DefaultConfigPath(os.Getenv) {
		cmd = AgentConfigEnv + "=" + shellWord(path) + " " + cmd
	}
	return cmd
}

// shellWordRe is a word a shell reads as it is.
var shellWordRe = regexp.MustCompile(`^[A-Za-z0-9_@%+=:,./-]+$`)

// shellWord is s as a shell word: as it is, else in single quotes.
func shellWord(s string) string {
	if shellWordRe.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// ---- the ticket's first message

// TicketOptions are the options a ticket's first message gives its session, each "" for its
// default: the review effort and the plan effort (auto leaving each to the session's judgment of the
// change's risk), and the planner, who drafts the plan (the session itself, else a Fable subagent or
// Codex), with the planner's effort (its own default for none).
type TicketOptions struct {
	Review        string
	Plan          string
	Planner       string
	PlannerEffort string
}

// optionVars are the placeholders of the options a ticket prompt takes, each with its value: auto
// for no review or plan effort, session for no planner (PlannerValue).
func (o TicketOptions) optionVars() []string {
	return []string{"review", cmp.Or(o.Review, keys.ReviewAuto), "plan", cmp.Or(o.Plan, keys.PlanAuto), "planner", PlannerValue(o.Planner, o.PlannerEffort)}
}

// lines are the lines of a ticket's first message saying the options given, review effort, plan
// effort then planner, but for those the prompt places itself (placed).
func (o TicketOptions) lines(placed func(name string) bool) []string {
	var out []string
	if o.Review != "" && o.Review != keys.ReviewAuto && !placed("review") {
		out = append(out, ReviewLine(o.Review))
	}
	if o.Plan != "" && o.Plan != keys.PlanAuto && !placed("plan") {
		out = append(out, PlanLine(o.Plan))
	}
	if o.Planner != "" && o.Planner != keys.PlannerSession && !placed("planner") {
		out = append(out, PlannerLine(o.Planner, o.PlannerEffort))
	}
	return out
}

// TicketMessage is the first message of ticket key's session: the ticket operation's skill and the
// key, its prompt filled in, or the built-in; then, with options other than their defaults, a blank
// line and the lines saying them, one under the other (ReviewLine, PlanLine, PlannerLine), but for
// those the prompt filled in places itself ({review}, {plan}, {planner}: fillPlaces); then, with
// extra instructions, a blank line and them.
func (c *Config) TicketMessage(key string, opts TicketOptions, extra, sessionID string) (string, error) {
	return c.ticketStart(KeyOf(key), opts, extra, sessionID)
}

func (c *Config) ticketStart(k opKey, opts TicketOptions, extra, sessionID string) (string, error) {
	msg, placed, err := c.ticketPrompt(k, opts, sessionID)
	if err != nil {
		return "", err
	}
	if lines := opts.lines(placed); len(lines) > 0 {
		msg += "\n\n" + strings.Join(lines, "\n")
	}
	if extra = strings.TrimSpace(extra); extra != "" {
		msg += "\n\n" + extra
	}
	return capOp("ticket", k.key, msg, MaxTicketStart)
}

// ticketPrompt is the ticket operation's message for ticket k, before the options' lines: its skill
// and the key, its prompt filled in, or the built-in; and placed, which tells the options whose
// placeholders the prompt places itself (fillPlaces), none but a prompt's.
func (c *Config) ticketPrompt(k opKey, opts TicketOptions, sessionID string) (msg string, placed func(name string) bool, err error) {
	e := c.OpEnvOf(k)
	o := c.EffectiveOperations().ticket
	placed = func(string) bool { return false }
	switch {
	case o.skill():
		return o.skills[0] + " " + k.key, placed, nil
	case o.prompt():
		issue, brief := k.key, ""
		if k.noTicket {
			issue, brief = "", c.briefPath(k.key)
		}
		tpl, err := c.opTemplate("ticket", o)
		if err != nil {
			return "", nil, err
		}
		vars := e.vars(append([]string{"issue", issue, "brief", brief, "session_id", sessionID, "lock_wait", e.lockWait, "lock_release", e.lockRelease},
			opts.optionVars()...)...)
		placed = func(name string) bool { return fillPlaces(tpl, name, vars) }
		msg, err = capOp("ticket", k.key, FillText(tpl, vars), MaxOpMessage)
		return msg, placed, err
	default:
		msg, err = capOp("ticket", k.key, e.builtinTicket(c.briefPath(k.key), sessionID), MaxOpMessage)
		return msg, placed, err
	}
}

// ticketStartOptions is a ticket's first message with each option a token, as the page previews it
// for options other than a review effort alone: {review}, {plan} and {planner} where the prompt
// places them, and {options} where the lines of the others go, for the page to fill with the lines
// of those given. A prompt that places all three takes no {options}.
func (c *Config) ticketStartOptions(k opKey) (string, error) {
	msg, placed, err := c.ticketPrompt(k, TicketOptions{Review: "{review}", Plan: "{plan}", Planner: "{planner}"}, "{session_id}")
	if err != nil {
		return "", err
	}
	if !placed("review") || !placed("plan") || !placed("planner") {
		msg += "{options}"
	}
	return msg, nil
}

// ReviewLine is the line of a ticket's first message that gives its session the review effort.
func ReviewLine(review string) string { return "Review effort: " + review }

// PlanLine is the line of a ticket's first message that gives its session the plan effort: how much
// research its plan takes.
func PlanLine(plan string) string { return "Plan effort: " + plan }

// ReposLine is the line of a ticket's first message that names the repos its workspace takes.
func ReposLine(repos []string) string { return "Repos: " + strings.Join(repos, ", ") }

// QAEnvLine is the line of a ticket's first message that says where it verifies: sandbox, its own
// sandbox, or dev, the shared dev env through its queue.
func QAEnvLine(env string) string { return "QA env: " + env }

// StopAfterLine is the line of a ticket's first message that has its session stop after a step,
// research for a start that only researches.
func StopAfterLine(step string) string { return "Stop after: " + step }

// MaxPassesLine is the line of a ticket's first message that caps its automatic review passes.
func MaxPassesLine(n int) string { return "Max passes: " + strconv.Itoa(n) }

// PlannerLine is the line of a ticket's first message that names who drafts its plan, a planner other
// than the session, with the planner's effort when one is given.
func PlannerLine(planner, effort string) string { return "Planner: " + PlannerValue(planner, effort) }

// PlannerValue is a planner as a ticket's first message and the {planner} placeholder say it:
// session for none, else the planner, "at" its effort when one is given ("codex at xhigh").
func PlannerValue(planner, effort string) string {
	if planner == "" || planner == keys.PlannerSession {
		return keys.PlannerSession
	}
	if effort == "" {
		return planner
	}
	return planner + " at " + effort
}

// ---- approvals

// ApprovalMessage is what a ticket's session is told once its work is approved: of everything with no
// file (round 0: the board's Commit & Open Draft PRs, Submit Review approving all with nothing to add),
// of everything with the approval file of round n, or of what covers says only.
func (c *Config) ApprovalMessage(key string, n int, path, covers string) (string, error) {
	round := ""
	if n > 0 {
		round = strconv.Itoa(n)
	}
	return c.approval(KeyOf(key), round, path, covers)
}

func (c *Config) approval(k opKey, round, path, covers string) (string, error) {
	ops := c.EffectiveOperations()
	o, key := ops.approve, k.key
	if o.skill() {
		steps := make([]string, len(o.skills))
		for i, s := range o.skills {
			steps[i] = s + " " + key
		}
		switch {
		case round == "":
			return key + " has been reviewed and approved. Run " + strings.Join(steps, ", then ") + ".", nil
		case covers == "":
			return key + " has been reviewed and approved, round " + round + ": read " + path + ", then run " + strings.Join(steps, ", then ") + ".", nil
		}
		tail := ""
		if ops.ticket.skill() {
			tail = ", as " + ops.ticket.skills[0] + "'s Review rounds say"
		}
		return key + " has been approved in part, round " + round + " (covers " + covers + "): read " + path + ", then run " + textx.AndList(steps) +
			" for what it covers only" + tail + ".", nil
	}
	head := key + " has been reviewed and approved."
	switch {
	case round != "" && covers == "":
		head = key + " has been reviewed and approved, round " + round + ": read " + path + " first."
	case round != "":
		head = key + " has been approved in part, round " + round + " (covers " + covers + "): read " + path + " first, and act on what it covers only."
	}
	e := c.OpEnvOf(k)
	body := e.builtinApprove(round, path, covers)
	if o.prompt() {
		var err error
		if body, err = c.fillOp("approve", key, o, e.vars("round", round, "approval", path, "covers", covers)); err != nil {
			return "", err
		}
	}
	return capOp("approve", key, head+"\n\n"+body, MaxOpMessage)
}

// ---- review rounds

// ReviewRoundMessage is what ticket key's session is told to address the review feedback of round n
// in its file at path: the review round's skill, its prompt, or, without them, the Review rounds of
// the ticket operation's skill, else the built-in, before or after the hand-off (ask.Early).
func (c *Config) ReviewRoundMessage(key string, n int, path string, ask FeedbackAsk) (string, error) {
	return c.reviewRound(KeyOf(key), strconv.Itoa(n), path, ask)
}

// RoundHead is a round's first words: which round of which ticket, what it covers, and the file to
// read, with what it carries comments on.
func RoundHead(key, round, path string, ask FeedbackAsk) string {
	head := key + " review feedback, round " + round
	if ask.Covers != "" {
		head += " (covers " + ask.Covers + ")"
	}
	head += ": read " + path
	if ask.Carries != "" {
		head += ", with comments on " + ask.Carries + ","
	}
	return head
}

func (c *Config) reviewRound(k opKey, round, path string, ask FeedbackAsk) (string, error) {
	ops := c.EffectiveOperations()
	o, key := ops.reviewRound, k.key
	e := c.OpEnvOf(k)
	switch {
	case o.skill():
		return o.skills[0] + " " + key + " " + path, nil
	case o.prompt():
		before, after := "", "after the hand-off"
		if ask.Early {
			before, after = "before the hand-off", ""
		}
		return c.fillOp("review_round", key, o, e.vars("read", RoundHead(key, round, path, ask), "round", round, "path", path, "covers", ask.Covers,
			"rest", ask.Rest, "carries", ask.Carries, "before_handoff", before, "after_handoff", after, "lock_wait", e.lockWait, "lock_release", e.lockRelease))
	case ops.ticket.skill():
		return DeferredReviewRound(ops.ticket.skills[0], key, round, path, ask), nil
	}
	return capOp("review_round", key, e.builtinReviewRound(round, path, ask), MaxOpMessage)
}

// FreshRoundPrompt opens the conversation round n of a ticket's review starts in (fresh_rounds): the
// ticket operation's skill on the key, then FreshRoundNote, then the round's own prompt. It is false
// with fresh_rounds off, or a ticket operation that is no skill, which a new conversation needs to
// know how the ticket is worked.
func (c *Config) FreshRoundPrompt(key string, n int, round string) (string, bool) {
	ops := c.EffectiveOperations()
	if !c.freshRounds() || !ops.ticket.skill() || key == "" {
		return "", false
	}
	return ops.ticket.skills[0] + " " + key + "\n\n" + FreshRoundNote(c.WorkbenchCommand(), key, n) + "\n\n" + round, true
}

// FreshRoundNote tells a conversation opened for round n of a ticket's review where the ticket stands:
// in its docs, worktrees and ledger, and in what came of the rounds before, which `workbench review
// KEY --rounds` lists (wb, how the session runs Workbench; "" leaves the commands out), and to keep
// what came of this round with it.
func FreshRoundNote(wb, key string, n int) string {
	note := "This is a fresh session for a review round of a ticket already under way: its work so far is in its docs, " +
		"its worktrees and its ledger, not in this conversation. Pick it up where they leave it, without starting it over"
	if wb == "" {
		return note + ", then take this round:"
	}
	cmd := wb + " " + ReviewCmdName + " " + key
	return note + "; `" + cmd + " --rounds` lists the rounds before this one and what came of each. Once this round is done, keep " +
		"what came of it with the round, `" + cmd + " --round " + strconv.Itoa(n) + " --outcome <file>`, Markdown naming each comment " +
		"and what you did about it, under a head of `---` lines at its top: `summary: <one line>`, a `check: <name> | pass or fail | <counts, " +
		"or the failing test>` per test run, `qa: pass or fail | <verdict>` if QA ran, `commits: <first>..<last>`, then `---`. " +
		"Then take this round:"
}

// DeferredReviewRound is the built-in round that hands its protocol to the Review rounds of the ticket
// operation's skill, ticket, for a round before the hand-off too.
func DeferredReviewRound(ticket, key, round, path string, ask FeedbackAsk) string {
	read := RoundHead(key, round, path, ask)
	var where, prompt string
	if ask.Early {
		where, prompt = "where you answer the comments", read+" and address every comment as "+ticket+"'s Review rounds say for a round "+
			"before the hand-off (in Phase 1: revise the plan and build nothing before the gate), keep the reviewer's own edits, then answer each "+
			"comment in the hand-off's \"Review round "+round+"\" section if it is written by then, else in your report of the round, and set the status "+
			"as those Review rounds say"
	} else {
		where, prompt = "in the hand-off", read+" and address every comment (research, implement, QA as "+ticket+" does), "+
			"keep the reviewer's own edits, then update the hand-off with a \"Review round "+round+"\" section answering each comment and set the ticket awaiting-review again"
	}
	if ask.Rest != "" {
		prompt += "; the reviewer is still reviewing " + ask.Rest + ": leave those files alone unless a fix here needs them, and say so " + where
	}
	return prompt + "."
}

// ---- PR feedback

// PRFeedbackMessage is what ticket key's session is told to address round n of its PRs' feedback on
// GitHub, in its file at path: comments counts them ("3 comments"), prs names the PRs they are on.
func (c *Config) PRFeedbackMessage(key string, n int, path, comments, prs string) (string, error) {
	return c.prFeedback(KeyOf(key), strconv.Itoa(n), path, comments, prs)
}

func (c *Config) prFeedback(k opKey, round, path, comments, prs string) (string, error) {
	ops := c.EffectiveOperations()
	o, key := ops.prFeedback, k.key
	e := c.OpEnvOf(k)
	switch {
	case o.skill():
		return o.skills[0] + " " + key + " " + path, nil
	case o.prompt():
		return c.fillOp("pr_feedback", key, o, e.vars("round", round, "path", path, "comments", comments, "prs", prs))
	case ops.ticket.skill():
		t := ops.ticket.skills[0]
		return key + " review feedback, round " + round + " (from GitHub: " + comments + " on " + prs + "): read " + path + " and address every comment in code " +
			"(research, implement, QA as " + t + " does), keep the reviewer's own edits, and write nothing to GitHub: no reply, comment, review, " +
			"reaction, resolve, label, or PR title or body edit (not even the gh pr edit " + t + " asks for), which the user does; " +
			"then update the hand-off with a \"Review round " + round + "\" section answering each comment and set the ticket awaiting-review again.", nil
	}
	return capOp("pr_feedback", key, e.builtinPRFeedback(round, path, comments, prs), MaxOpMessage)
}

// ---- Pull in latest main

// PullMainMessage is what ticket key's session is told to pull the latest main in: choices are the
// repos' words, repo=strategy[,push], sorted.
func (c *Config) PullMainMessage(key, choices string) (string, error) {
	return c.pullMain(KeyOf(key), choices)
}

func (c *Config) pullMain(k opKey, choices string) (string, error) {
	o, key := c.EffectiveOperations().pullMain, k.key
	e := c.OpEnvOf(k)
	switch {
	case o.skill():
		return strings.TrimSpace(o.skills[0] + " " + key + " " + choices), nil
	case o.prompt():
		return c.fillOp("pull_main", key, o, e.vars("choices", choices))
	}
	return capOp("pull_main", key, e.builtinPullMain(choices), MaxOpMessage)
}

// PullChoices names what carries the repos' choices of Pull in latest main, as a repo whose name
// cannot go there is told: S's arguments, else the pull prompt's choices.
func (o operations) PullChoices() string {
	if o.pullMain.skill() {
		return o.pullMain.skills[0] + "'s arguments"
	}
	return "the pull prompt's choices"
}

// ---- Run reviewer

// reviewPRLine is a pull request as the reviewer's message names it: its link, repo#n, title, the
// worktree's folder in the space, its base as origin's ref, and its fork, "" when git found none.
type reviewPRLine struct {
	url, ref, title, dir, base, fork string
}

// reviewPRs is what the reviewer of the review space at space is told, ticket k's pull requests prs
// (title the space's): the review_prs operation's skill with their links, then a blank line and the
// drafts note; its prompt filled in, the note its {drafts}; or the built-in, which ends with the note
// (reviewspace.go's ReviewPRsMessage).
func (c *Config) reviewPRs(k opKey, space, title string, prs []reviewPRLine) (string, error) {
	o := c.EffectiveOperations().reviewPRs
	e := c.OpEnvOf(k)
	urls, refs, dirs := make([]string, len(prs)), make([]string, len(prs)), make([]string, len(prs))
	for i, pr := range prs {
		urls[i], refs[i], dirs[i] = pr.url, pr.ref, pr.dir
	}
	switch {
	case o.skill():
		return capOp("review_prs", k.key, o.skills[0]+" "+strings.Join(urls, " ")+"\n\n"+e.DraftsNote(space, prs), MaxOpMessage)
	case o.prompt():
		return c.fillOp("review_prs", k.key, o, map[string]string{"key": k.key, "key_lower": k.lower, "space": space, "urls": strings.Join(urls, " "),
			"prs": textx.AndList(refs), "dirs": strings.Join(dirs, ", "), "title": title, "gh": e.gh, "twg": e.twg, "drafts": e.DraftsNote(space, prs)})
	}
	return capOp("review_prs", k.key, e.builtinReviewPRs(space, title, prs), MaxOpMessage)
}

// DraftsNote is what the reviewer of the review space at space is told about depth, always its full
// review (--full, which a skill reads from its arguments), and what to do once its review is done: leave each finding and question as a draft review comment of Workbench's, the reviewer's,
// on its line of its pull request's folder, worded as it would go on GitHub, since the user may post
// it as it is (reviewgithub.go), under the bot's "sAI: " prefix; never repeat an open comment, and
// resolve its own the code now fixes; then sum up in the terminal. It reaches Workbench through `workbench review` (reviewcmd.go).
func (e opEnv) DraftsNote(space string, prs []reviewPRLine) string {
	cmd := e.workbench + " " + ReviewCmdName + " " + shellWord(space)
	folders := make([]string, len(prs))
	for i, pr := range prs {
		folders[i] = pr.ref + " in " + pr.dir + "/"
	}
	return "Run the reviewer's full review, --full, whatever the set's size: every persona agent it has, not one inline pass, and read " +
		"every changed file but generated ones. " +
		"Then leave your findings as drafts in Workbench for me to edit and post. First list the comments open there, `" + cmd + " --open`: " +
		"repeat none of mine (no author) or of your own earlier ones (author " + ReviewCmdAuthor + "), and resolve each of yours the code now fixes, `" +
		cmd + " --author " + ReviewCmdAuthor + " --resolve <id>,<id>`. Then write each verified finding and question not there yet to a JSON array in a " +
		"new file under $TMPDIR, never in this space, as {\"file\": \"<PR folder>/<path in its repo>\", \"side\": \"new\", \"start\": <line>, " +
		"\"end\": <last line>, \"body\": \"<comment>\", \"severity\": \"<blocking, point, question or nit>\", \"triage\": \"<you, agent or fyi>\", " +
		"\"reason\": \"<only for triage you: product call, reviewers disagree, plan conflict, customer copy, security, unproven, blocking or question>\"}, " +
		"side \"old\" with the base's line for a removed line; the PR folders: " + textx.AndList(folders) + ". " +
		"Triage you is a decision only I can make, agent a straightforward fix, fyi a note that need not go out; post the drafts of one PR together. " +
		"A body is the comment exactly as it would go on GitHub, since I may post it as it is: short, simple words, never a long paragraph. " +
		"A finding with a fix is markdown: a line \"sAI:\" (\"sAI: Blocking\" only where it blocks), then four sections, a blank line before " +
		"each, every one a \"#### \" heading over a line or two of text: \"#### Perceived Problem\", what is wrong, said as likely rather than " +
		"certain (\"Believe this…\", \"Think this…\"); \"#### Why\", what it breaks, for whom; \"#### How\", the scenario that causes it; " +
		"\"#### Suggestion\", the fix asked as a question (\"Should we…?\", \"Should this…?\"), with a suggestion block when it is short. A small change of opinion is one line, \"sAI nit: …\", and a question one line, \"sAI Q: …\". Post them with `" + cmd + " --author " + ReviewCmdAuthor + " --comments <file>`; one refused posts none, so fix " +
		"it and run that again. Then suggest a verdict and a summary per pull request for me to start from: a JSON array in another new " +
		"file under $TMPDIR of {\"url\": \"<PR URL>\", \"event\": \"<comment, approve or request_changes>\", \"body\": \"<the review's summary, " +
		"short>\"}, kept with `" + cmd + " --author " + ReviewCmdAuthor + " --verdicts <file>`; it posts nothing. " +
		"End with a short summary here: the verdict per pull request, how many drafts you left, and a " +
		"coverage line: how the review ran (inline or which persona agents) and what you did not read or check, and why. Write nothing to GitHub or Jira."
}

// ---- the built-in prompts: each clause on its condition

func When(on bool, s string) string {
	if on {
		return s
	}
	return ""
}

func (e opEnv) builtinTicket(brief, sessionID string) string {
	key, cli, docs := e.k.key, e.cliWord, e.docs
	var task string
	switch {
	case e.k.noTicket:
		task = "It has no Jira issue: its brief, " + brief + ", stands in for one, with its acceptance criteria (R-01…) and its guidance. Leave the brief as it is."
	case e.twg != "":
		task = "It is the Jira issue " + key + ": read it with its comments, parent and linked issues, `" + e.twgWord + " jira workitem get " + key + " --full -o json`."
	default:
		task = "It is the Jira issue " + key + ", which cannot be read from here: ask me for what it says when its key is not enough."
	}
	if cli != "" && e.k.noTicket {
		task += " Register this session with it: `" + cli + " start " + key + " --session " + sessionID + "`."
	} else if cli != "" {
		task += " Put it on the board: `" + cli + " start " + key + " --title \"<the issue's summary>\" --session " + sessionID + "`."
	}
	research := "Research the code it touches, in the main clones under " + e.clones + ", a folder per repo"
	if e.clones == "" {
		research = "Find the repos it touches (ask me where they are when the issue does not say) and research the code"
	}
	var space string
	if cli != "" {
		space = "Make the workspace with `" + cli + " space " + key + " <repo>…`" + When(e.clones != "", ", each <repo> the name of a clone under "+e.clones) +
			": a worktree of each repo the change touches, under " + e.space + ", on the ticket's branch; add repos the same way as the work grows."
	} else {
		space = "Work in a git worktree of each repo the change touches" + When(e.clones != "", ", made from its clone under "+e.clones) + ", under " + e.space +
			", on a new branch " + key + " from a freshly fetched origin/main."
	}
	space += " Edit only in those worktrees, and keep the ticket's documents in " + docs + "."
	// Without a ticket tool no ledger entry is made, so Workbench's Approve tells no session: the
	// approval is the user's own message in the session's terminal.
	later, approved := "a later message approves the work", "a message approves the work"
	if cli == "" {
		later, approved = "I approve the work in a message here", "I approve the work in a message here"
	}
	lines := []string{
		"Work on " + key + " until it is ready for review, then stop. Commits, pushes and pull requests wait until " + later + ".",
		"",
		"1. " + task,
		"2. " + research + ", then write the plan as " + docs + "/" + key + "-<topic>-plan.md: the problem, the approach with the files to change, " +
			"the acceptance criteria (R-01, R-02…), the tests, the risks and the open questions with your recommendation. Unless the change is trivial " +
			"(one repo, a few files, no open question), ask me to approve the plan with AskUserQuestion before you change any code" +
			When(cli != "", ", after `"+cli+" set "+key+" next \"gate: <the questions, comma-separated>\"`, and clear the gate with `"+cli+" set "+key+
				" next \"\"` once I approve it") +
			". An answer \"Read review round N first: <file>\" hands you that round's comments: handle them as step 7 says, then come back to your question. " +
			"A line `" + StopAfterLine("research") + "` after these steps ends the session once the plan is written: say \"Stopped after research, as asked\" " +
			"and stop before you ask me to approve it.",
		"3. " + space + " A line `" + ReposLine([]string{"<repo>", "<repo>"}) + "` after these steps names the repos to start with.",
		"4. " + When(cli != "", "Run `"+cli+" set "+key+" status implementing`, then implement") + When(cli == "", "Implement") +
			": a failing test first where the change allows it, then the change, then each repo's own build, linters and tests. Read your diff before you go on. " +
			"A line `" + ReviewLine("<light, medium, high or max>") + "` after these steps says how thoroughly to review the change before you hand it off; " +
			"without one, judge that by the change's risk.",
		"5. " + When(cli != "", "Run `"+cli+" set "+key+" status verifying`, then verify") + When(cli == "", "Verify") +
			" every acceptance criterion on a running build." +
			When(e.lockWait != "", " The shared environment "+e.env+" takes one ticket at a time: before you deploy there, wait for its lock in the "+
				"background with `"+e.lockWait+"` and go on with other work meanwhile, and release it with `"+e.lockRelease+"` as soon as "+
				"your checks there end. When Workbench tells you the lock was taken from you, stop using "+e.env+" at once and wait for it again. "+
				"When it tells you the user parked the ticket in the queue, keep that wait running, starting it again whenever it ends, and do other "+
				"work until the user resumes it, never requeueing, removing or resuming the ticket yourself. Its notices call the ticket tool `"+e.tool+
				"`, which is "+cli+".") +
			" For a change you can see, save screenshots as " + e.captures + "/" + e.k.lower + "_before_<state>.png before the change and " +
			e.captures + "/" + e.k.lower + "_after_<state>.png after it, the same <state> words for a pair. Write each verification run as " +
			docs + "/" + key + "-qa-<N>.md, N one more than the last one, never changing an earlier one: " + qaShape(key) + ". A failure goes back to step 4.",
		"6. Write the hand-off, " + docs + "/" + key + "-review.md: what changed in each repo and why, each criterion with its verdict and evidence, " +
			"the screenshots, how to see the change, the tests run and what was not tested, and anything left for me." +
			When(e.walk != "", " Then run `"+e.walk+"`, with your shell tool's timeout at 10 minutes, so the walkthrough of the changes is "+
				"ready for my review; if it does not end with \"ready\" or \"already current\", say so in the hand-off.") +
			When(cli != "", " Then run `"+cli+" set "+key+" status awaiting-review`.") +
			" Report the hand-off's path and stop.",
		"7. I review in Workbench. A message \"" + key + " review feedback, round N: read <file> …\" asks for changes: do what it says. Never commit, push, " +
			"open pull requests or write to Jira or GitHub until " + approved + ".",
	}
	return strings.Join(lines, "\n")
}

// qaShape is the shape of a QA report, as the Artifacts tab reads one: its title and verdict, then the
// table of its criteria, each with its verdict, evidence and captures.
func qaShape(key string) string {
	return "the title `# " + key + " QA <N>`, then the plain line (not bold) `Verdict: PASS`, `FAIL` or `UNVERIFIED` before any ## heading " +
		"(FAIL when a criterion fails, else UNVERIFIED when one is unverified), then `## Criteria` with the table `| ID | Criterion | Verdict | Evidence | Artifacts |`, " +
		"a row per criterion (R-01…), each verdict starting with PASS, FAIL or UNVERIFIED and Artifacts naming the screenshots that show it"
}

func (e opEnv) builtinApprove(round, approval, covers string) string {
	key, cli, docs, nt := e.k.key, e.cliWord, e.docs, e.k.noTicket
	commit := "1. In each worktree under " + e.space + " that has changes, commit the changes that belong to the work"
	if len(e.localFiles) > 0 {
		commit += ", never " + strings.Join(e.localFiles, ", ") + " or anything under " + docs + "."
	} else {
		commit += ", never anything under " + docs + "."
	}
	if covers != "" {
		commit += " This approval covers " + covers + " only: commit only the files its file lists, and leave the rest uncommitted."
	}
	if len(e.smallCommits) > 0 {
		commit += " In " + textx.AndList(e.smallCommits) + ", make small self-contained commits that each build; in every other repo, one commit for the work."
	} else {
		commit += " Make one commit per repo for the work."
	}
	commit += " Write each message as the repo's history does (`git log --oneline -n 20`): a short subject" + When(!nt, " starting with "+key) +
		" and a few lines on why."
	if approval != "" {
		commit += " Where the approval file marks a repo's commits amend, amend them instead of adding one."
	}
	if cli != "" {
		commit += " Record each repo's newest commit: `" + cli + " repo " + key + " <repo> --commit <sha>`."
	}
	push := "2. Push each repo's branch: `git push -u origin HEAD`" + When(approval != "", ", with --force-with-lease --force-if-includes where you amended") +
		". Never push to main or force-push otherwise, and stop at a push that is refused and report it."
	var prs string
	if e.gh != "" {
		prs = "3. For each pushed repo" + When(covers != "", " the approval covers") + ", open a draft pull request with `" + e.gh + " pr create --draft`, " +
			"titled with the work's summary" + When(!nt, " after \""+key+": \"") + ", its body from the hand-off " + docs + "/" + key + "-review.md " +
			"(what changed and why, how it was tested, the screenshots); for a repo that has one, update its body (`" + e.gh + " pr edit --body-file`) " +
			"when the change no longer matches it." + When(cli != "", " Record each: `"+cli+" repo "+key+" <repo> --pr <url>`.")
	} else {
		prs = "3. GitHub's gh is not on this machine's PATH: list the branches you pushed, for me to open their pull requests."
	}
	report := "Report the pull requests' links and stop."
	if e.gh == "" {
		report = "Report the branches you pushed and stop."
	}
	end := "4. " + When(approval != "", "Add an \"Approval round "+round+"\" section to the hand-off with the commits, the pushes and the pull requests. ") +
		report + " Workbench moves the ticket on the board: do not set its status."
	return strings.Join([]string{"Commit the work and open draft pull requests:", commit, push, prs, end}, "\n")
}

func (e opEnv) builtinReviewRound(round, path string, ask FeedbackAsk) string {
	key, cli, docs := e.k.key, e.cliWord, e.docs
	read := RoundHead(key, round, path, ask)
	rest := When(ask.Rest != "", " The reviewer is still reviewing "+ask.Rest+": leave those files alone unless a fix here needs them, and say where you answer the comments when one does.")
	if ask.Early {
		return strings.Join([]string{
			strings.TrimSuffix(read, ",") + ", a round that comes before the hand-off. Address every comment for where the work stands:",
			"1. While you are still planning (no code yet), revise the plan in place, with a line per change in a \"## Revisions\" section at its end, " +
				"change no code, and go on to ask for the plan's approval as before.",
			"2. While you are implementing, take each comment as a change request or a question, build on the reviewer's own edits and never revert them, " +
				"then go on where you were." + rest,
			"3. Answer each comment in the \"Review round " + round + "\" section of " + docs + "/" + key + "-review.md if the hand-off is written by then, " +
				"else in your report of the round. Leave the ticket's status as it is.",
		}, "\n")
	}
	return strings.Join([]string{
		read + " and address every comment:",
		"1. Answer each question, and change the code where the answer shows it should change; build on the reviewer's own edits and never revert them. " +
			"For a comment on the plan, revise the plan in place, with a line per change in a \"## Revisions\" section at its end. For a comment on a " +
			"screenshot, open its annotated copy, fix what it points at and take that screenshot again under the same name." + rest,
		"2. Verify what you changed as you did before the hand-off: the tests, then the criteria the change touches" +
			When(e.lockWait != "", ", on "+e.env+" under its lock") + ", in a new " + docs + "/" + key + "-qa-<N>.md: " + qaShape(key) + ".",
		"3. Add a \"Review round " + round + "\" section to " + docs + "/" + key + "-review.md listing each comment (where it is and a short quote) with " +
			"what you did: changed (where), answered (the answer) or declined (why); bring the rest of the hand-off up to date.",
		"4. " + When(e.walk != "", "Run `"+e.walk+"` again, then ") + When(cli != "", "run `"+cli+" set "+key+" status awaiting-review`, ") +
			"report the round briefly and stop. Commit and push nothing: that waits for an approval.",
	}, "\n")
}

func (e opEnv) builtinPRFeedback(round, path, comments, prs string) string {
	key, cli, docs := e.k.key, e.cliWord, e.docs
	return key + " review feedback, round " + round + " (from GitHub: " + comments + " on " + prs + "): read " + path + " and address every comment in code: " +
		"change what it asks, building on the reviewer's own edits, and verify the change as you did before the hand-off. Write nothing to GitHub " +
		"(no reply, comment, review, reaction, resolve, label, or pull request title or body edit): I do that. Then add a \"Review round " + round +
		"\" section to " + docs + "/" + key + "-review.md answering each comment, " + When(e.walk != "", "run `"+e.walk+"`, ") +
		When(cli != "", "run `"+cli+" set "+key+" status awaiting-review`, ") + "report briefly and stop. Commit and push nothing: that waits for an approval."
}

func (e opEnv) builtinPullMain(choices string) string {
	key, cli, docs := e.k.key, e.cliWord, e.docs
	keep := "anything under " + docs
	if len(e.localFiles) > 0 {
		keep = strings.Join(e.localFiles, ", ") + " or " + keep
	}
	return strings.Join([]string{
		"Pull the latest origin/main into " + key + "'s repos, each as chosen: " + choices + ". Leave any repo not named alone. In each named repo's worktree under " + e.space + ":",
		"1. Check that it is on the ticket's branch with no rebase, merge or cherry-pick in progress, then run `git fetch origin main`. Stash the uncommitted " +
			"changes that belong to the work (never " + keep + ") and bring them back at the end, still uncommitted.",
		"2. rebase: `git rebase origin/main`, each conflict fix folded into the commit being replayed. squash: rebase, then squash the branch's commits into one " +
			"with the first one's message. merge: `git merge origin/main`, the conflict fixes in the merge commit. update, for a branch with no commits of its own: " +
			"`git merge --ff-only origin/main`. skip: nothing.",
		"3. Resolve each conflict by what both sides meant, reading the ticket's plan and hand-off in " + docs + ". At a conflict you cannot resolve with " +
			"confidence, put the repo back as it was and say what decision it needs.",
		"4. Run the repo's quick checks (its build, and the tests of the packages the branch changes) before any push.",
		"5. With ,push: push once done, with --force-with-lease --force-if-includes after a rebase or squash. Never push a repo without ,push, never create " +
			"a branch on origin, and stop at a refused push.",
		"Then " + When(cli != "", "record the head of each repo you rebased, squashed or merged with `"+cli+" repo "+key+" <repo> --commit <sha>` (not of one you updated), ") +
			"add a dated entry for this pull to a \"Main pulled in\" section at the end of " + docs + "/" + key + "-review.md if the hand-off is written, and report per repo " +
			"what moved, each conflict and how you resolved it, the checks and the push.",
	}, "\n")
}

func (e opEnv) builtinReviewPRs(space, title string, prs []reviewPRLine) string {
	key := e.k.key
	lines := []string{"Review the pull requests of " + key + When(title != "", " (“"+title+"”)") + ", someone else's work, in this workspace, " + space +
		", where each is checked out at its head:"}
	for _, pr := range prs {
		against := "compared with " + pr.base + ": its diff is `git -C " + pr.dir + " diff " + pr.base + "...HEAD`"
		if pr.fork != "" {
			against = "compared with " + pr.base + " at " + pr.fork + ", where it forked: its diff is `git -C " + pr.dir + " diff " + pr.fork + "`"
		}
		lines = append(lines, "- "+pr.ref+When(pr.title != "", " “"+pr.title+"”")+" ("+pr.url+") in "+pr.dir+"/, "+against)
	}
	var read string
	switch {
	case e.twg != "" && e.gh != "":
		read = "1. Learn what the change should do: the Jira issue, `" + e.twgWord + " jira workitem get " + key + " -o json`, and each pull request's description and discussion, `" + e.gh + " pr view <link> --comments`."
	case e.twg != "":
		read = "1. Learn what the change should do: the Jira issue, `" + e.twgWord + " jira workitem get " + key + " -o json`."
	case e.gh != "":
		read = "1. Learn what the change should do from each pull request's description and discussion, `" + e.gh + " pr view <link> --comments`."
	default:
		read = "1. Learn what the change should do from the pull requests' titles and their commits' messages."
	}
	return strings.Join(append(lines,
		read,
		"2. Read each diff and the code around it: correctness, edge cases, error handling, security, tests that are missing or do not test the change, "+
			"and where the pull requests meet (an API one adds and another calls), whether they agree.",
		"3. Report your findings, the most severe first, each with where it is as a link from this folder, [<folder>/<file>:<line>](<folder>/<file>:<line>), "+
			"what is wrong, why it matters and a fix; then a verdict per pull request: approve, comment or request changes, and why.",
		"4. "+e.DraftsNote(space, prs),
		"This is a review only: change no file of this space, commit or push nothing, and write nothing to GitHub or Jira (no comment, review, approval, "+
			"label or status), which I do myself."), "\n")
}

// ---- what the agents' prompts say of the operations

// TicketSession is how the agents' prompts name a ticket session's work: the ticket operation's skill
// run on KEY, else the ticket prompt.
func (o operations) TicketSession() string {
	if o.ticket.skill() {
		return o.ticket.skills[0] + " KEY"
	}
	return "the ticket prompt"
}

// Ship is how the agents' prompts say an approved ticket's work is committed: by the approve skills,
// else by its session.
func (o operations) Ship() string {
	if !o.approve.skill() {
		return "its session commits the work and opens draft PRs"
	}
	if len(o.approve.skills) == 1 {
		return o.approve.skills[0] + " KEY commits and opens draft PRs"
	}
	return o.ApproveSkills() + " commit and open draft PRs"
}

// BoardCmd is the sentence that names the board's command, "" without one.
func (o operations) BoardCmd() string {
	if o.board.skill() {
		return " " + o.board.skills[0] + " prints the board."
	}
	return ""
}

// TicketSkill, ApproveSkills, PullSkill and BoardSkill are the skills as the agents' texts take them,
// each "" when the operation is not a skill.
func (o operations) TicketSkill() string { return o.ticket.skillName() }
func (o operations) PullSkill() string   { return o.pullMain.skillName() }
func (o operations) BoardSkill() string  { return o.board.skillName() }

// ApproveSkills are the approve skills, each on KEY: "A KEY and B KEY".
func (o operations) ApproveSkills() string {
	steps := make([]string, len(o.approve.skills))
	for i, s := range o.approve.skills {
		steps[i] = s + " KEY"
	}
	return textx.AndList(steps)
}

func (o operation) skillName() string {
	if len(o.skills) == 1 {
		return o.skills[0]
	}
	return ""
}

// ---- what the page and the flags say of them

// OpInfo is an operation as GET /api/profile tells the page: its mode (skill, prompt or builtin), its
// skills, the label the page names it by, its prompt file, and for a built-in round, the skill of the
// ticket operation whose Review rounds it hands the round to.
type OpInfo struct {
	Mode     string   `json:"mode"`
	Skills   []string `json:"skills"`
	Label    string   `json:"label"`
	File     string   `json:"file,omitempty"`
	DefersTo string   `json:"defersTo,omitempty"`
}

// byName are the operations by name.
func (o operations) byName() map[string]operation {
	return map[string]operation{"ticket": o.ticket, "approve": o.approve, "review_round": o.reviewRound, "pr_feedback": o.prFeedback,
		"pull_main": o.pullMain, "review_prs": o.reviewPRs, "board": o.board}
}

// Info are the operations as GET /api/profile tells them, by the page's names.
func (o operations) Info() map[string]OpInfo {
	pageNames := map[string]string{"ticket": "ticket", "approve": "approve", "review_round": "reviewRound", "pr_feedback": "prFeedback",
		"pull_main": "pullMain", "review_prs": "reviewPrs", "board": "board"}
	out := map[string]OpInfo{}
	for name, op := range o.byName() {
		i := OpInfo{Mode: "builtin", Skills: []string{}}
		switch {
		case op.skill():
			i.Mode, i.Skills, i.Label = "skill", slices.Clone(op.skills), strings.Join(op.skills, " and ")
		case op.prompt():
			i.Mode, i.Label, i.File = "prompt", "the "+opNouns[name], strings.TrimPrefix(op.file, "@")
		case name != "board":
			i.Label = "the built-in " + opNouns[name]
			if (name == "review_round" || name == "pr_feedback") && o.ticket.skill() {
				i.DefersTo = o.ticket.skills[0]
			}
		}
		out[pageNames[name]] = i
	}
	return out
}

// Modes are the operations as -print-config prints them: each one's mode and what it is.
func (o operations) Modes() map[string]string {
	out := map[string]string{}
	for name, op := range o.byName() {
		switch {
		case op.skill():
			out[name] = "skill " + strings.Join(op.skills, ", ")
		case op.file != "":
			out[name] = "prompt " + op.file
		case op.tpl != "":
			out[name] = "prompt (inline)"
		case name == "board":
			out[name] = "none"
		case (name == "review_round" || name == "pr_feedback") && o.ticket.skill():
			out[name] = "builtin (defers to " + o.ticket.skills[0] + ")"
		default:
			out[name] = "builtin"
		}
	}
	return out
}

// Previews are the messages the page shows before it sends one, rendered with tokens it fills in:
// {key}, {key_lower}, {session_id}, {review}, {plan}, {planner}, {options} and {choices}. A ticket's
// start previews with no option, with a review effort (ticketStartReview, ticketStartNoTicketReview),
// and with plan options, each option a token and {options} for the lines of those the prompt does not
// place (ticketStartOptions, ticketStartNoTicketOptions). A message that cannot be rendered previews
// as why.
func (c *Config) Previews() map[string]string {
	out := map[string]string{}
	set := func(name, msg string, err error) {
		if err != nil {
			msg = err.Error()
		}
		out[name] = msg
	}
	review := TicketOptions{Review: "{review}"}
	msg, err := c.ticketStart(previewKey(false), TicketOptions{}, "", "{session_id}")
	set("ticketStart", msg, err)
	msg, err = c.ticketStart(previewKey(true), TicketOptions{}, "", "{session_id}")
	set("ticketStartNoTicket", msg, err)
	msg, err = c.ticketStart(previewKey(false), review, "", "{session_id}")
	set("ticketStartReview", msg, err)
	msg, err = c.ticketStart(previewKey(true), review, "", "{session_id}")
	set("ticketStartNoTicketReview", msg, err)
	msg, err = c.ticketStartOptions(previewKey(false))
	set("ticketStartOptions", msg, err)
	msg, err = c.ticketStartOptions(previewKey(true))
	set("ticketStartNoTicketOptions", msg, err)
	msg, err = c.approval(previewKey(false), "", "", "")
	set("submit", msg, err)
	msg, err = c.pullMain(previewKey(false), "{choices}")
	set("pullMain", msg, err)
	return out
}

// PrintPrompt is -print-prompt's output for operation name: each message it types, rendered with
// the values of each call as tokens, under a line naming the case.
func (c *Config) PrintPrompt(name string) (string, error) {
	type form struct {
		what   string
		render func() (string, error)
	}
	var forms []form
	switch name {
	case "ticket":
		start := func(noTicket bool, opts TicketOptions) func() (string, error) {
			return func() (string, error) { return c.ticketStart(previewKey(noTicket), opts, "", "{session_id}") }
		}
		forms = []form{{"a Jira key", start(false, TicketOptions{})},
			{"a Jira key, with a review effort", start(false, TicketOptions{Review: "{review}"})},
			{"a Jira key, with every option", start(false, TicketOptions{Review: "{review}", Plan: "{plan}", Planner: "{planner}"})},
			{"a no-ticket item", start(true, TicketOptions{})}}
	case "approve":
		forms = []form{{"everything, no approval file", func() (string, error) { return c.approval(previewKey(false), "", "", "") }},
			{"everything, with an approval file", func() (string, error) { return c.approval(previewKey(false), "{round}", "{approval}", "") }},
			{"in part", func() (string, error) { return c.approval(previewKey(false), "{round}", "{approval}", "{covers}") }}}
	case "review_round":
		ask := FeedbackAsk{Covers: "{covers}", Rest: "{rest}", Carries: "{carries}"}
		early := ask
		early.Early = true
		forms = []form{{"after the hand-off", func() (string, error) { return c.reviewRound(previewKey(false), "{round}", "{path}", ask) }},
			{"before the hand-off", func() (string, error) { return c.reviewRound(previewKey(false), "{round}", "{path}", early) }}}
	case "pr_feedback":
		forms = []form{{"a round", func() (string, error) {
			return c.prFeedback(previewKey(false), "{round}", "{path}", "{comments}", "{prs}")
		}}}
	case "pull_main":
		forms = []form{{"a pull", func() (string, error) { return c.pullMain(previewKey(false), "{choices}") }}}
	case "review_prs":
		forms = []form{{"a review space", func() (string, error) {
			return c.reviewPRs(previewKey(false), "{space}", "{title}", []reviewPRLine{{url: "{url}", ref: "{repo}#{n}", title: "{pr_title}", dir: "{dir}", base: "{base}", fork: "{fork}"}})
		}}}
	case "board":
		if skill := c.EffectiveOperations().board.skillName(); skill != "" {
			return skill + "\n", nil
		}
		return "", errors.New("operations.board is not set: the agents name no board command")
	default:
		return "", fmt.Errorf("%q is no operation: give one of %s", name, strings.Join(opNames, ", "))
	}
	var b strings.Builder
	for i, f := range forms {
		msg, err := f.render()
		if err != nil {
			return "", err
		}
		if i > 0 {
			b.WriteString("\n")
		}
		fmt.Fprintf(&b, "# %s, %s\n%s\n", name, f.what, msg)
	}
	return b.String(), nil
}

// ---- typing a message into a live claude

// AsPaste reports a message a session's claude takes as a paste rather than as typed keys: one of
// more than a line, as the built-in prompts are, or with a tab, which typed would drive claude's
// input.
func AsPaste(msg string) bool { return strings.ContainsAny(msg, "\n\t") }

// ErrNoPaste is a message the session's pane did not take as a paste: its claude asks for no
// bracketed paste right now (still starting, or busy in a command), or the pane is in a tmux mode
// that would take it. Nothing was typed.
var ErrNoPaste = errors.New("the session takes no paste right now")

func DefaultConfigPath(getenv func(string) string) string {
	return filepath.Join(getenv("HOME"), ".config", "workbench", "config.json")
}

// FeedbackAsk is what a round's prompt says beyond its file, as the round was recorded: what a round
// with a scope covers, what the reviewer is still reviewing, the kinds of comments a round of
// everything carries; and, worked out as the round goes out, never kept, whether the ticket's work is
// still to be handed off (Early: see handedOff).
type FeedbackAsk struct {
	Covers  string `json:"covers,omitempty"`
	Rest    string `json:"rest,omitempty"`
	Carries string `json:"carries,omitempty"`
	Early   bool   `json:"-"`
}

// AgentConfigEnv names, in the agent's environment, the config Workbench runs on, whose twg the
// gate runs (AgentConfigVar).
const AgentConfigEnv = "WORKBENCH_CONFIG"

const ReviewCmdAuthor = "reviewer" // --author's default

const ReviewCmdName = "review"

// SpaceCapturesFolder is the folder of a space's QA captures, in its docs folder (space_docs_folder).
const SpaceCapturesFolder = "qa"
