//go:build darwin || linux

package tickets

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	reviewpkg "github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/web"
)

// POST /api/sessions/local tracks work with no Jira issue, a no-ticket item, through the ticket
// lifecycle. A new item gets a key, nt-<slug of its title>, and a brief standing in for the issue,
// <docs_dir>/<key>-brief.md: its title, acceptance criteria (R-01…), guidance, and the model, effort,
// review effort and plan options it starts with. Unlike the item's other docs (ticketdocs.go) the
// brief stays in docs_dir, as it outlives the item's space: it comes before the space, and Back to To
// Do takes the space and keeps the brief, which `ticket clean --reset` brings back to docs_dir should
// the space's docs folder hold one; a plain `ticket clean`, of the finished item, removes it. `ticket
// start <key> --title T --jira <brief_ref>` puts it on the board; its session then starts on the
// ticket's first prompt in <key>-<n> through the launcher of every ticket session, or, not started
// now, it waits in the to-do lane. An item's key alone starts it later, from its brief as its docs
// folders hold it (FindTicketDoc).

const (
	maxLocalTitle     = 200      // characters
	MaxLocalCriteria  = 30       // acceptance criteria
	MaxLocalCriterion = 500      // characters
	MaxLocalGuidance  = 16 << 10 // bytes
	maxLocalBody      = 1 << 20  // the request body read
	maxSlug           = 40
)

var (
	// criterionMarker is what a pasted criterion may start with: a list marker, an R-xx label, or both.
	criterionMarker = regexp.MustCompile(`^(?:[-*+•]\s+|\d{1,3}[.)]\s+)?(?:[Rr]-?\d{1,3}\s*[:.)]\s*)?`)
)

// localInput is what POST /api/sessions/local takes: a new item, or the key of one to start.
type localInput struct {
	key             string
	title, guidance string
	launch          briefLaunch
	criteria        []string
	start, replace  bool
	cols, rows      int
}

// briefLaunch are the options an item's session starts with, as its brief's ## Options section
// keeps them: claude's model and effort, the review effort, the plan effort, the planner and its
// effort; "" for each left to its default.
type briefLaunch struct {
	model, effort, review, plan, planner, plannerEffort string
	repos, qaEnv, permissionMode, stopAfter             string // repos comma-separated, so launches compare
}

// ticketInput is the launch of key's session with these options.
func (l briefLaunch) ticketInput(key string) terminal.TicketInput {
	return terminal.TicketInput{Ticket: key, Model: l.model, Effort: l.effort, Review: l.review, Plan: l.plan, Planner: l.planner, PlannerEffort: l.plannerEffort,
		Repos: terminal.RepoList([]string{l.repos}), QAEnv: l.qaEnv, PermissionMode: l.permissionMode, StopAfter: l.stopAfter}
}

// or is l with what it leaves out taken from def, the planner and its effort together.
func (l briefLaunch) or(def briefLaunch) briefLaunch {
	out := briefLaunch{model: cmp.Or(l.model, def.model), effort: cmp.Or(l.effort, def.effort), review: cmp.Or(l.review, def.review), plan: cmp.Or(l.plan, def.plan),
		planner: l.planner, plannerEffort: l.plannerEffort,
		repos: cmp.Or(l.repos, def.repos), qaEnv: cmp.Or(l.qaEnv, def.qaEnv), permissionMode: cmp.Or(l.permissionMode, def.permissionMode), stopAfter: cmp.Or(l.stopAfter, def.stopAfter)}
	if l.planner == "" {
		out.planner, out.plannerEffort = def.planner, def.plannerEffort
	}
	return out
}

// LocalItem is what POST /api/sessions/local answers.
type LocalItem struct {
	Key       string `json:"key"`
	Title     string `json:"title"`
	Brief     string `json:"brief"` // the brief's path
	Started   bool   `json:"started"`
	Name      string `json:"name,omitempty"`      // the session, <key>-<n>
	SessionID string `json:"sessionId,omitempty"` // its claude conversation
	Workspace string `json:"workspace"`           // <spaces_dir>/<key>, which the session creates
	// Error says what failed after the item was created: the session did not start, so the item
	// waits in the to-do lane, or the status could not be set.
	Error string `json:"error,omitempty"`
}

// handleLocal is POST /api/sessions/local {title, acs, guidance, model?, effort?, review?, plan?,
// planner?, plannerEffort?, start?, cols, rows}, or {key, model?, effort?, review?, plan?, planner?,
// plannerEffort?, replace?, cols, rows} for an item created before.
//
// A new item gets the first free key of nt-<slug>, nt-<slug>-2…, and its brief, never written over
// an existing one, in docs_dir, which the first brief makes; `ticket start` registers it. With start
// (the default) its session starts as a ticket session does; otherwise, or should the session not
// start, `ticket set <key> status todo` leaves it waiting in the to-do lane. A key starts its item's
// session, which needs the ledger entry and the brief; the model, effort, review effort and plan
// options default to the brief's (the planner and its effort together), an existing session answers
// 409 {name, error, dead} as POST /api/sessions/ticket does, replace included, and an item in the
// to-do lane or parked moves to research. The answer is {key, title, brief, started, name?,
// sessionId?, workspace, error?}.
func (o *TicketOps) handleLocal(w http.ResponseWriter, r *http.Request) {
	in, err := readLocalInput(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if in.key != "" {
		o.startLocal(w, r, in)
		return
	}
	o.createLocal(w, r, in)
}

// createLocal creates a new item, and starts its session when asked.
func (o *TicketOps) createLocal(w http.ResponseWriter, r *http.Request, in localInput) {
	cfg := o.S.Cfg
	dir, err := briefFolder(cfg)
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	if in.start {
		if err := o.Term.Ready(); err != nil {
			httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
			return
		}
		if cwd := cfg.EffectiveTicketCwd(); !fsx.IsDir(cwd) {
			httpx.HTTPErr(w, http.StatusInternalServerError, fmt.Errorf("ticket_cwd %s is not a directory", cwd))
			return
		}
	}
	if !o.WaitCLI(w, r) {
		return
	}
	defer o.UnlockCLI()
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop a creation halfway
	key, err := o.newNoTicketKey(in.title)
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	item := LocalItem{Key: key, Title: in.title, Brief: filepath.Join(dir, spaces.BriefName(key)), Workspace: filepath.Join(cfg.EffectiveSpacesDir(), key)}
	if err := fsx.WriteNewFile(item.Brief, []byte(briefMarkdown(key, in))); err != nil {
		code := http.StatusInternalServerError
		if errors.Is(err, fs.ErrExist) {
			code, err = http.StatusConflict, fmt.Errorf("%s exists already", item.Brief)
		}
		httpx.HTTPErr(w, code, err)
		return
	}
	if err := o.registerLocal(ctx, key, in.title); err != nil {
		_ = os.Remove(item.Brief)
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	if in.start {
		started, _, err := o.Term.StartTicket(in.launch.ticketInput(key), false, in.cols, in.rows)
		if err == nil {
			item.Started, item.Name, item.SessionID, item.Workspace = true, started.Name, started.SessionID, started.Workspace
			httpx.WriteJSON(w, item)
			return
		}
		item.Error = "the session did not start: " + err.Error()
	}
	if st := o.RunCLI(ctx, "set", key, "status", keyspkg.StatusTodo); !st.OK() {
		item.Error = reviewpkg.JoinErrors(item.Error, reviewpkg.CLIFailure(st))
	}
	httpx.WriteJSON(w, item)
}

// registerLocal puts a new item on the board: `ticket start`, its brief named as brief_ref names it,
// whose ledger entry must then hold the key. The caller holds the CLI lock.
func (o *TicketOps) registerLocal(ctx context.Context, key, title string) error {
	st := o.RunCLI(ctx, "start", key, "--title", title, "--jira", o.S.Cfg.EffectiveBriefRef(key))
	if !st.OK() {
		return errors.New(reviewpkg.CLIFailure(st))
	}
	if _, _, err := o.LedgerEntry(key); err != nil {
		return fmt.Errorf("%s ran, but the ledger has no entry for %s: %w", st.Cmd, key, err)
	}
	return nil
}

// startLocal starts the session of an item created before.
func (o *TicketOps) startLocal(w http.ResponseWriter, r *http.Request, in localInput) {
	t, code, err := o.LedgerEntry(in.key)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	path := spaces.FindTicketDoc(o.S.Cfg, in.key, spaces.BriefName(in.key))
	brief, err := github.ReadBrief(path)
	if err != nil {
		httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("%s has no brief, %s, in %s", in.key, spaces.BriefName(in.key), strings.Join(spaces.TicketDocDirs(o.S.Cfg, in.key), " or ")))
		return
	}
	if err := o.Term.Ready(); err != nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
		return
	}
	launch := in.launch.or(briefOptions(brief)).ticketInput(in.key)
	started, code, err := o.Term.StartTicket(launch, in.replace, in.cols, in.rows)
	if err != nil {
		terminal.WriteStartError(w, code, err)
		return
	}
	item := LocalItem{Key: in.key, Title: cmp.Or(t.Title, github.BriefTitle(brief)), Brief: path, Started: true, Name: started.Name,
		SessionID: started.SessionID, Workspace: started.Workspace}
	if t.Status == keyspkg.StatusParked || t.Status == keyspkg.StatusTodo {
		ctx := context.WithoutCancel(r.Context()) // the session started: its status change goes with it
		_ = o.LockCLI(ctx)
		defer o.UnlockCLI()
		if st := o.RunCLI(ctx, "set", in.key, "status", keyspkg.StatusResearch); !st.OK() {
			item.Error = reviewpkg.CLIFailure(st)
		}
	}
	httpx.WriteJSON(w, item)
}

// ---- input ----

// readLocalInput reads and checks the request.
func readLocalInput(r *http.Request) (localInput, error) {
	v, criteria, err := localValues(r)
	if err != nil {
		return localInput{}, err
	}
	in := localInput{key: strings.TrimSpace(v.Get("key")), start: true}
	if s := v.Get("start"); s != "" {
		if in.start, err = strconv.ParseBool(s); err != nil {
			return localInput{}, fmt.Errorf("bad start %q", s)
		}
	}
	if in.replace, err = textx.BoolValue(v, "replace"); err != nil {
		return localInput{}, err
	}
	l := &in.launch
	if l.model, l.effort, err = terminal.LaunchOptions(v.Get("model"), v.Get("effort")); err != nil {
		return localInput{}, err
	}
	if l.review, err = terminal.ReviewOption(v.Get("review")); err != nil {
		return localInput{}, err
	}
	if l.plan, l.planner, l.plannerEffort, err = terminal.PlanOptions(v.Get("plan"), v.Get("planner"), v.Get("plannerEffort")); err != nil {
		return localInput{}, err
	}
	start := terminal.TicketInput{Repos: terminal.RepoList(v["repos"]), QAEnv: v.Get("qaEnv"), PermissionMode: v.Get("permissionMode"), StopAfter: v.Get("stopAfter")}
	repos, qaEnv, mode, stopAfter, err := terminal.StartOptions(start, configpkg.TicketDefaults{})
	if err != nil {
		return localInput{}, err
	}
	l.repos, l.qaEnv, l.permissionMode, l.stopAfter = strings.Join(repos, ", "), qaEnv, mode, stopAfter
	in.cols, in.rows = terminal.TermSize(v.Get("cols"), v.Get("rows"))
	if in.key != "" {
		switch {
		case !keyspkg.IsNoTicketKey(in.key):
			return localInput{}, fmt.Errorf("not a no-ticket key: %q", in.key)
		case strings.TrimSpace(v.Get("title")) != "" || len(splitCriteria(criteria)) > 0 || strings.TrimSpace(v.Get("guidance")) != "":
			return localInput{}, errors.New("an existing item's brief stays as written: send its key without a title, criteria or guidance")
		case !in.start:
			return localInput{}, errors.New("a key with start false does nothing")
		}
		return in, nil
	}
	if in.title, err = LocalTitle(v.Get("title")); err != nil {
		return localInput{}, err
	}
	if in.criteria, err = localCriteria(criteria); err != nil {
		return localInput{}, err
	}
	if in.guidance, err = localGuidance(v.Get("guidance")); err != nil {
		return localInput{}, err
	}
	return in, nil
}

// localValues reads the request's parameters as RequestValues does, and the acceptance criteria,
// acs, apart: a JSON array of strings or a JSON string, else form values, every one of them split
// into lines.
func localValues(r *http.Request) (url.Values, []string, error) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		v, err := httpx.RequestValues(r)
		if err != nil {
			return nil, nil, err
		}
		return v, v["acs"], nil
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxLocalBody+1))
	if err != nil {
		return nil, nil, err
	}
	if len(body) > maxLocalBody {
		return nil, nil, fmt.Errorf("the request is over %d bytes", maxLocalBody)
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	v, err := httpx.RequestValues(r)
	if err != nil {
		return nil, nil, err
	}
	var fields struct {
		ACs json.RawMessage `json:"acs"`
	}
	_ = json.Unmarshal(body, &fields) // RequestValues read it as an object
	raw := bytes.TrimSpace(fields.ACs)
	if len(raw) == 0 || string(raw) == "null" {
		return v, r.URL.Query()["acs"], nil
	}
	var list []string
	if json.Unmarshal(raw, &list) == nil {
		return v, list, nil
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return v, []string{text}, nil
	}
	return nil, nil, errors.New("acs must be an array of strings, or text with one criterion a line")
}

// LocalTitle checks a title: one line of 1 to maxLocalTitle characters, its runs of white space
// made single spaces.
func LocalTitle(s string) (string, error) {
	s = strings.Join(strings.Fields(s), " ")
	switch n := utf8.RuneCountInString(s); {
	case !utf8.ValidString(s) || strings.ContainsFunc(s, unicode.IsControl):
		return "", errors.New("the title must be one line of text")
	case n == 0:
		return "", errors.New("a title is required")
	case n > maxLocalTitle:
		return "", fmt.Errorf("the title is %d characters, at most %d", n, maxLocalTitle)
	}
	return s, nil
}

// splitCriteria splits the criteria into lines, without blank ones, list markers or R-xx labels:
// the brief numbers them itself.
func splitCriteria(values []string) []string {
	var out []string
	for _, v := range values {
		for line := range strings.SplitSeq(strings.ReplaceAll(v, "\r", "\n"), "\n") {
			line = strings.Join(strings.Fields(line), " ")
			if line = strings.TrimSpace(criterionMarker.ReplaceAllString(line, "")); line != "" {
				out = append(out, line)
			}
		}
	}
	return out
}

// localCriteria checks the acceptance criteria: at most MaxLocalCriteria lines of text of at most
// MaxLocalCriterion characters.
func localCriteria(values []string) ([]string, error) {
	list := splitCriteria(values)
	if len(list) > MaxLocalCriteria {
		return nil, fmt.Errorf("%d acceptance criteria, at most %d", len(list), MaxLocalCriteria)
	}
	for i, c := range list {
		if !utf8.ValidString(c) || strings.ContainsFunc(c, unicode.IsControl) {
			return nil, fmt.Errorf("acceptance criterion %d must be text", i+1)
		}
		if n := utf8.RuneCountInString(c); n > MaxLocalCriterion {
			return nil, fmt.Errorf("acceptance criterion %d is %d characters, at most %d", i+1, n, MaxLocalCriterion)
		}
	}
	return list, nil
}

// localGuidance checks the guidance: Markdown text of at most MaxLocalGuidance bytes, its line ends
// made \n and its blank lines around it dropped, and its level 1 and 2 headings made level 3.
func localGuidance(s string) (string, error) {
	s = strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
	s = strings.TrimRight(s, " \t\n")
	for {
		line, rest, ok := strings.Cut(s, "\n")
		if !ok || strings.TrimSpace(line) != "" {
			break
		}
		s = rest
	}
	switch {
	case len(s) > MaxLocalGuidance:
		return "", fmt.Errorf("the guidance is %d bytes, at most %d", len(s), MaxLocalGuidance)
	case !utf8.ValidString(s) || strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }):
		return "", errors.New("the guidance must be text")
	}
	return textx.DemoteHeadings(s), nil
}

// ---- the brief ----

// briefFolder is the folder of the briefs, docs_dir, made when it is not there yet as MakeDocsDir
// makes it: a first brief is its first file.
func briefFolder(cfg *configpkg.Config) (string, error) { return spaces.MakeDocsDir(cfg) }

// briefMarkdown is a new item's brief, as the ticket's session reads it.
func briefMarkdown(key string, in localInput) string {
	parts := []string{"# " + in.title, "Key: " + key + " (no Jira ticket)", "## Acceptance criteria"}
	if len(in.criteria) > 0 {
		lines := make([]string, len(in.criteria))
		for i, c := range in.criteria {
			lines[i] = fmt.Sprintf("- R-%02d: %s", i+1, c)
		}
		parts = append(parts, strings.Join(lines, "\n"))
	}
	parts = append(parts, "## Guidance")
	if in.guidance != "" {
		parts = append(parts, in.guidance)
	}
	l := in.launch
	var opts []string
	if l.model != "" {
		opts = append(opts, "- Model: "+l.model)
	}
	if l.effort != "" {
		opts = append(opts, "- Effort: "+l.effort)
	}
	if l.review != "" && l.review != keyspkg.ReviewAuto {
		opts = append(opts, "- "+configpkg.ReviewLine(l.review))
	}
	if l.plan != "" && l.plan != keyspkg.PlanAuto {
		opts = append(opts, "- "+configpkg.PlanLine(l.plan))
	}
	if l.planner != "" && l.planner != keyspkg.PlannerSession {
		opts = append(opts, "- "+configpkg.PlannerLine(l.planner, l.plannerEffort))
	}
	if l.repos != "" {
		opts = append(opts, "- "+configpkg.ReposLine(terminal.RepoList([]string{l.repos})))
	}
	if l.qaEnv != "" {
		opts = append(opts, "- "+configpkg.QAEnvLine(l.qaEnv))
	}
	if l.permissionMode != "" {
		opts = append(opts, "- Permission mode: "+l.permissionMode)
	}
	if l.stopAfter != "" {
		opts = append(opts, "- "+configpkg.StopAfterLine(l.stopAfter))
	}
	if len(opts) > 0 {
		parts = append(parts, "## Options", strings.Join(opts, "\n"))
	}
	return strings.Join(parts, "\n\n") + "\n"
}

// briefOptions reads the "- Model:", "- Effort:", "- Review effort:", "- Plan effort:", "- Planner:",
// "- Repos:", "- QA env:", "- Permission mode:" and "- Stop after:" lines of a brief's last ## Options section, leaving out values claude would refuse, review and
// plan efforts unknown, and a planner, "fable" or "codex at xhigh", unknown or at an effort it lacks.
func briefOptions(md string) briefLaunch {
	var l briefLaunch
	lines := strings.Split(md, "\n")
	start := -1
	for i, line := range lines {
		if strings.TrimSpace(line) == "## Options" {
			start = i + 1
		}
	}
	if start < 0 {
		return l
	}
	for _, line := range lines[start:] {
		if strings.HasPrefix(line, "#") {
			break
		}
		name, value, ok := strings.Cut(strings.TrimPrefix(strings.TrimSpace(line), "- "), ":")
		value = strings.Trim(strings.TrimSpace(value), "`")
		lower := strings.ToLower(value)
		switch name = strings.ToLower(strings.TrimSpace(name)); {
		case !ok:
		case name == "model" && terminal.ModelRe.MatchString(value):
			l.model = value
		case name == "effort" && slices.Contains(terminal.EffortLevels, lower):
			l.effort = lower
		case name == "review effort" && slices.Contains(terminal.ReviewEfforts, lower):
			l.review = lower
		case name == "plan effort" && slices.Contains(terminal.PlanEfforts, lower):
			l.plan = lower
		case name == "planner":
			planner, effort, _ := strings.Cut(lower, " at ")
			if _, p, e, err := terminal.PlanOptions("", planner, effort); err == nil && p != "" {
				l.planner, l.plannerEffort = p, e
			}
		case name == "repos":
			if repos, _, _, _, err := terminal.StartOptions(terminal.TicketInput{Repos: terminal.RepoList([]string{value})}, configpkg.TicketDefaults{}); err == nil {
				l.repos = strings.Join(repos, ", ")
			}
		case name == "qa env" && slices.Contains(terminal.QAEnvs, lower):
			l.qaEnv = lower
		case name == "permission mode" && slices.Contains(terminal.PermissionModes, value):
			l.permissionMode = value
		case name == "stop after" && slices.Contains(terminal.StopAfters, lower):
			l.stopAfter = lower
		}
	}
	return l
}

// ---- keys ----

// Translit spells in ASCII the letters a slug would lose (é as e, ß as ss) and drops typographic
// quotes, as web/translit.json maps them: the New Ticket Session dialog previews keys with the same
// table.
var Translit = sync.OnceValue(func() *strings.Replacer {
	var table map[string]string
	data, err := web.FS.ReadFile("translit.json")
	if err == nil {
		err = json.Unmarshal(data, &table)
	}
	if err != nil {
		slog.Warn("cannot read web/translit.json, no-ticket keys leave out the letters it spells", "error", err)
	}
	pairs := make([]string, 0, 2*len(table))
	for from, to := range table {
		pairs = append(pairs, from, to)
	}
	return strings.NewReplacer(pairs...)
})

// noTicketSlug is a title in kebab case, the letters translit knows spelled in ASCII: lower-case
// ASCII letters and digits, at most maxSlug long, cut after a word unless that loses over half of
// it. A title that starts nt- loses that, so no key reads nt-nt-. "item" stands in for a title
// without any, and goes before one of digits only, whose key would
// be Jira-shaped.
func noTicketSlug(title string) string {
	s := strings.Trim(textx.NonSlug.ReplaceAllString(strings.ToLower(Translit().Replace(title)), "-"), "-")
	for strings.HasPrefix(s, configpkg.NoTicketPrefix) {
		s = strings.TrimPrefix(s, configpkg.NoTicketPrefix)
	}
	if len(s) > maxSlug {
		cut := s[:maxSlug]
		if i := strings.LastIndexByte(cut, '-'); s[maxSlug] != '-' && i >= maxSlug/2 {
			cut = cut[:i]
		}
		s = strings.TrimRight(cut, "-")
	}
	switch {
	case s == "":
		return "item"
	case keyspkg.JiraShapedNT.MatchString(configpkg.NoTicketPrefix + s):
		return "item-" + s[:min(len(s), maxSlug-len("item-"))]
	}
	return s
}

// newNoTicketKey picks a new item's key: nt-<slug>, else the first free of nt-<slug>-2, -3…. A key
// is taken while a ledger entry (archived too), space, tmux session (sessionTickets) or file of
// docs_dir has it, so a new key never prefixes the files of another by a hyphen. The caller holds
// the CLI lock.
func (o *TicketOps) newNoTicketKey(title string) (string, error) {
	base := configpkg.NoTicketPrefix + noTicketSlug(title)
	var docNames []string
	for _, name := range fsx.DirNames(o.S.Cfg.EffectiveDocsDir()) {
		docNames = append(docNames, strings.ToLower(name)) // a case-insensitive file system takes NT-X-brief.md for nt-x-brief.md
	}
	sessions := o.sessionTickets()
	for n := 1; n < 1000; n++ {
		key := base
		if n > 1 {
			key += "-" + strconv.Itoa(n)
		}
		if keyspkg.IsNoTicketKey(key) && !o.keyTaken(key, docNames, sessions) {
			return key, nil
		}
	}
	return "", fmt.Errorf("no free key like %s", base)
}

func (o *TicketOps) keyTaken(key string, docNames []string, sessions map[string]bool) bool {
	cfg := o.S.Cfg
	for _, path := range []string{filepath.Join(cfg.EffectiveTicketsDir(), key+".json"), filepath.Join(cfg.EffectiveTicketsDir(), "archive", key+".json"),
		filepath.Join(cfg.EffectiveSpacesDir(), key)} {
		if _, err := os.Lstat(path); !errors.Is(err, fs.ErrNotExist) {
			return true
		}
	}
	return sessions[key] || slices.ContainsFunc(docNames, func(name string) bool { return strings.HasPrefix(name, key+"-") })
}

// sessionTickets are the tickets of the terminals' tmux sessions: those they are tagged with, and the
// ones sessions of before name, <key>-claude; none when tmux cannot be used.
func (o *TicketOps) sessionTickets() map[string]bool {
	keys := map[string]bool{}
	if o.Term.Ready() != nil {
		return keys
	}
	list, _ := o.Term.Sessions()
	for _, s := range list {
		if s.Ticket != "" {
			keys[s.Ticket] = true
		}
		if key, ok := strings.CutSuffix(s.Name, "-claude"); ok {
			keys[key] = true
		}
	}
	return keys
}
