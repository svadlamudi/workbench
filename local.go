//go:build darwin || linux

package main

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
	"maps"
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
)

// POST /api/sessions/local tracks work with no Jira issue, a no-ticket item, through the ticket
// lifecycle. A new item gets a key, nt-<slug of its title>, and a brief standing in for the issue,
// <docs_dir>/<key>-brief.md: its title, acceptance criteria (R-01…), guidance, and the model, effort
// and review effort it starts with. Unlike the item's other docs (ticketdocs.go) the brief stays in
// docs_dir, as it outlives the item's space: it comes before the space, and Back to To Do takes the
// space and keeps the brief, which `ticket clean --reset` brings back to docs_dir should the space's
// docs folder hold one; a plain `ticket clean`, of the finished item, removes it. `ticket start <key>
// --title T --jira <brief_ref>` puts it on the board; its session then starts on the ticket's first
// prompt in <key>-<n> through the launcher of every ticket session, or, not started now, it waits in
// the to-do lane. An item's key alone starts it later, from its brief as its docs folders hold it
// (findTicketDoc).

const (
	maxLocalTitle     = 200      // characters
	maxLocalCriteria  = 30       // acceptance criteria
	maxLocalCriterion = 500      // characters
	maxLocalGuidance  = 16 << 10 // bytes
	maxLocalBody      = 1 << 20  // the request body read
	maxSlug           = 40
	briefSuffix       = "-brief.md"
)

var (
	// criterionMarker is what a pasted criterion may start with: a list marker, an R-xx label, or both.
	criterionMarker = regexp.MustCompile(`^(?:[-*+•]\s+|\d{1,3}[.)]\s+)?(?:[Rr]-?\d{1,3}\s*[:.)]\s*)?`)
	// shallowHeading is a Markdown heading of level 1 or 2.
	shallowHeading = regexp.MustCompile(`^( {0,3})#{1,2}(\s|$)`)
	fenceLine      = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})")
)

func briefName(key string) string { return key + briefSuffix }

// localInput is what POST /api/sessions/local takes: a new item, or the key of one to start.
type localInput struct {
	key                                    string
	title, guidance, model, effort, review string
	criteria                               []string
	start, replace                         bool
	cols, rows                             int
}

// localItem is what POST /api/sessions/local answers.
type localItem struct {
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

// handleLocal is POST /api/sessions/local {title, acs, guidance, model?, effort?, review?, start?,
// cols, rows}, or {key, model?, effort?, review?, replace?, cols, rows} for an item created before.
//
// A new item gets the first free key of nt-<slug>, nt-<slug>-2…, and its brief, never written over
// an existing one, in docs_dir, which the first brief makes; `ticket start` registers it. With start
// (the default) its session starts as a ticket session does; otherwise, or should the session not
// start, `ticket set <key> status todo` leaves it waiting in the to-do lane. A key starts its item's
// session, which needs the ledger entry and the brief; the model, effort and review effort default to
// the brief's, an existing session answers 409 {name, error, dead} as POST /api/sessions/ticket does,
// replace included, and an item in the to-do lane or parked moves to research. The answer is {key,
// title, brief, started, name?, sessionId?, workspace, error?}.
func (o *ticketOps) handleLocal(w http.ResponseWriter, r *http.Request) {
	in, err := readLocalInput(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if in.key != "" {
		o.startLocal(w, r, in)
		return
	}
	o.createLocal(w, r, in)
}

// createLocal creates a new item, and starts its session when asked.
func (o *ticketOps) createLocal(w http.ResponseWriter, r *http.Request, in localInput) {
	cfg := o.s.cfg
	dir, err := briefFolder(cfg)
	if err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	if in.start {
		if err := o.term.ready(); err != nil {
			httpErr(w, http.StatusServiceUnavailable, err)
			return
		}
		if cwd := cfg.ticketCwd(); !isDir(cwd) {
			httpErr(w, http.StatusInternalServerError, fmt.Errorf("ticket_cwd %s is not a directory", cwd))
			return
		}
	}
	if !o.waitCLI(w, r) {
		return
	}
	defer o.unlockCLI()
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop a creation halfway
	key, err := o.newNoTicketKey(in.title)
	if err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	item := localItem{Key: key, Title: in.title, Brief: filepath.Join(dir, briefName(key)), Workspace: filepath.Join(cfg.spacesDir(), key)}
	if err := writeNewFile(item.Brief, []byte(briefMarkdown(key, in))); err != nil {
		code := http.StatusInternalServerError
		if errors.Is(err, fs.ErrExist) {
			code, err = http.StatusConflict, fmt.Errorf("%s exists already", item.Brief)
		}
		httpErr(w, code, err)
		return
	}
	if err := o.registerLocal(ctx, key, in.title); err != nil {
		_ = os.Remove(item.Brief)
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	if in.start {
		started, _, err := o.term.startTicket(ticketInput{Ticket: key, Model: in.model, Effort: in.effort, Review: in.review}, false, in.cols, in.rows)
		if err == nil {
			item.Started, item.Name, item.SessionID, item.Workspace = true, started.Name, started.SessionID, started.Workspace
			writeJSON(w, item)
			return
		}
		item.Error = "the session did not start: " + err.Error()
	}
	if st := o.runCLI(ctx, "set", key, "status", statusTodo); !st.ok() {
		item.Error = joinErrors(item.Error, cliFailure(st))
	}
	writeJSON(w, item)
}

// registerLocal puts a new item on the board: `ticket start`, its brief named as brief_ref names it,
// whose ledger entry must then hold the key. The caller holds the CLI lock.
func (o *ticketOps) registerLocal(ctx context.Context, key, title string) error {
	st := o.runCLI(ctx, "start", key, "--title", title, "--jira", o.s.cfg.briefRef(key))
	if !st.ok() {
		return errors.New(cliFailure(st))
	}
	if _, _, err := o.ledgerEntry(key); err != nil {
		return fmt.Errorf("%s ran, but the ledger has no entry for %s: %w", st.Cmd, key, err)
	}
	return nil
}

// startLocal starts the session of an item created before.
func (o *ticketOps) startLocal(w http.ResponseWriter, r *http.Request, in localInput) {
	t, code, err := o.ledgerEntry(in.key)
	if err != nil {
		httpErr(w, code, err)
		return
	}
	path := findTicketDoc(o.s.cfg, in.key, briefName(in.key))
	brief, err := readBrief(path)
	if err != nil {
		httpErr(w, http.StatusNotFound, fmt.Errorf("%s has no brief, %s, in %s", in.key, briefName(in.key), strings.Join(ticketDocDirs(o.s.cfg, in.key), " or ")))
		return
	}
	if err := o.term.ready(); err != nil {
		httpErr(w, http.StatusServiceUnavailable, err)
		return
	}
	model, effort, review := briefOptions(brief)
	launch := ticketInput{Ticket: in.key, Model: cmp.Or(in.model, model), Effort: cmp.Or(in.effort, effort), Review: cmp.Or(in.review, review)}
	started, code, err := o.term.startTicket(launch, in.replace, in.cols, in.rows)
	if err != nil {
		writeStartError(w, code, err)
		return
	}
	item := localItem{Key: in.key, Title: cmp.Or(t.Title, briefTitle(brief)), Brief: path, Started: true, Name: started.Name,
		SessionID: started.SessionID, Workspace: started.Workspace}
	if t.Status == statusParked || t.Status == statusTodo {
		ctx := context.WithoutCancel(r.Context()) // the session started: its status change goes with it
		_ = o.lockCLI(ctx)
		defer o.unlockCLI()
		if st := o.runCLI(ctx, "set", in.key, "status", statusResearch); !st.ok() {
			item.Error = cliFailure(st)
		}
	}
	writeJSON(w, item)
}

// cliFailure says how a CLI command failed: the command and its first line of output.
func cliFailure(st cliStep) string {
	return fmt.Sprintf("%s failed: %s", st.Cmd, cmp.Or(headLine(st.Output), "exit status "+strconv.Itoa(st.ExitCode)))
}

func joinErrors(a, b string) string {
	if a == "" {
		return b
	}
	return a + "; " + b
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
	if in.replace, err = boolValue(v, "replace"); err != nil {
		return localInput{}, err
	}
	if in.model, in.effort, err = launchOptions(v.Get("model"), v.Get("effort")); err != nil {
		return localInput{}, err
	}
	if in.review, err = reviewOption(v.Get("review")); err != nil {
		return localInput{}, err
	}
	in.cols, in.rows = termSize(v.Get("cols"), v.Get("rows"))
	if in.key != "" {
		switch {
		case !isNoTicketKey(in.key):
			return localInput{}, fmt.Errorf("not a no-ticket key: %q", in.key)
		case strings.TrimSpace(v.Get("title")) != "" || len(splitCriteria(criteria)) > 0 || strings.TrimSpace(v.Get("guidance")) != "":
			return localInput{}, errors.New("an existing item's brief stays as written: send its key without a title, criteria or guidance")
		case !in.start:
			return localInput{}, errors.New("a key with start false does nothing")
		}
		return in, nil
	}
	if in.title, err = localTitle(v.Get("title")); err != nil {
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

// localValues reads the request's parameters as requestValues does, and the acceptance criteria,
// acs, apart: a JSON array of strings or a JSON string, else form values, every one of them split
// into lines.
func localValues(r *http.Request) (url.Values, []string, error) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		v, err := requestValues(r)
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
	v, err := requestValues(r)
	if err != nil {
		return nil, nil, err
	}
	var fields struct {
		ACs json.RawMessage `json:"acs"`
	}
	_ = json.Unmarshal(body, &fields) // requestValues read it as an object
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

// localTitle checks a title: one line of 1 to maxLocalTitle characters, its runs of white space
// made single spaces.
func localTitle(s string) (string, error) {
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

// localCriteria checks the acceptance criteria: at most maxLocalCriteria lines of text of at most
// maxLocalCriterion characters.
func localCriteria(values []string) ([]string, error) {
	list := splitCriteria(values)
	if len(list) > maxLocalCriteria {
		return nil, fmt.Errorf("%d acceptance criteria, at most %d", len(list), maxLocalCriteria)
	}
	for i, c := range list {
		if !utf8.ValidString(c) || strings.ContainsFunc(c, unicode.IsControl) {
			return nil, fmt.Errorf("acceptance criterion %d must be text", i+1)
		}
		if n := utf8.RuneCountInString(c); n > maxLocalCriterion {
			return nil, fmt.Errorf("acceptance criterion %d is %d characters, at most %d", i+1, n, maxLocalCriterion)
		}
	}
	return list, nil
}

// localGuidance checks the guidance: Markdown text of at most maxLocalGuidance bytes, its line ends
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
	case len(s) > maxLocalGuidance:
		return "", fmt.Errorf("the guidance is %d bytes, at most %d", len(s), maxLocalGuidance)
	case !utf8.ValidString(s) || strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }):
		return "", errors.New("the guidance must be text")
	}
	return demoteHeadings(s), nil
}

// demoteHeadings makes the level 1 and 2 headings of Markdown text level 3, outside code fences, so
// that none of it reads as a section of the brief.
func demoteHeadings(s string) string {
	lines := strings.Split(s, "\n")
	fence := ""
	for i, line := range lines {
		if m := fenceLine.FindStringSubmatch(line); m != nil {
			switch {
			case fence == "":
				fence = m[1]
			case m[1][0] == fence[0] && len(m[1]) >= len(fence) && strings.TrimSpace(line[len(m[0]):]) == "":
				fence = ""
			}
			continue
		}
		if fence == "" {
			lines[i] = shallowHeading.ReplaceAllString(line, "${1}###${2}")
		}
	}
	return strings.Join(lines, "\n")
}

// ---- the brief ----

// briefFolder is the folder of the briefs, docs_dir, made when it is not there yet as makeDocsDir
// makes it: a first brief is its first file.
func briefFolder(cfg *config) (string, error) { return makeDocsDir(cfg) }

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
	var opts []string
	if in.model != "" {
		opts = append(opts, "- Model: "+in.model)
	}
	if in.effort != "" {
		opts = append(opts, "- Effort: "+in.effort)
	}
	if in.review != "" && in.review != reviewAuto {
		opts = append(opts, "- "+reviewLine(in.review))
	}
	if len(opts) > 0 {
		parts = append(parts, "## Options", strings.Join(opts, "\n"))
	}
	return strings.Join(parts, "\n\n") + "\n"
}

// readBrief reads a brief, which must be a regular file, as GET /api/tickets/docs shows it.
func readBrief(path string) (string, error) {
	if fi, err := os.Lstat(path); err != nil || !fi.Mode().IsRegular() {
		return "", errors.New("not a regular file")
	}
	doc, err := readTicketDoc(path)
	return doc.Markdown, err
}

// briefTitle is a brief's title, its first "# " line.
func briefTitle(md string) string {
	for line := range strings.SplitSeq(md, "\n") {
		if title, ok := strings.CutPrefix(line, "# "); ok {
			return strings.TrimSpace(title)
		}
	}
	return ""
}

// briefOptions reads the "- Model:", "- Effort:" and "- Review effort:" lines of a brief's last
// ## Options section, leaving out values claude would refuse and review efforts unknown.
func briefOptions(md string) (model, effort, review string) {
	lines := strings.Split(md, "\n")
	start := -1
	for i, line := range lines {
		if strings.TrimSpace(line) == "## Options" {
			start = i + 1
		}
	}
	if start < 0 {
		return "", "", ""
	}
	for _, line := range lines[start:] {
		if strings.HasPrefix(line, "#") {
			break
		}
		name, value, ok := strings.Cut(strings.TrimPrefix(strings.TrimSpace(line), "- "), ":")
		value = strings.Trim(strings.TrimSpace(value), "`")
		switch name = strings.ToLower(strings.TrimSpace(name)); {
		case !ok:
		case name == "model" && modelRe.MatchString(value):
			model = value
		case name == "effort" && slices.Contains(effortLevels, strings.ToLower(value)):
			effort = strings.ToLower(value)
		case name == "review effort" && slices.Contains(reviewEfforts, strings.ToLower(value)):
			review = strings.ToLower(value)
		}
	}
	return model, effort, review
}

// writeNewFile writes a file that must not exist yet, whole or not at all: a temporary file in the
// same directory, linked to the name, which fails with fs.ErrExist rather than replace a file.
func writeNewFile(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Chmod(0o644)
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	if err = os.Link(f.Name(), path); err == nil || errors.Is(err, fs.ErrExist) {
		return err
	}
	// A file system without hard links: create the file exclusively instead.
	g, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	_, err = g.Write(data)
	if cerr := g.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(path)
	}
	return err
}

// ---- keys ----

// translit spells in ASCII the letters a slug would lose (é as e, ß as ss) and drops typographic
// quotes, as web/translit.json maps them: the New Ticket Session dialog previews keys with the same
// table.
var translit = sync.OnceValue(func() *strings.Replacer {
	var table map[string]string
	data, err := webFS.ReadFile("web/translit.json")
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
// it. "item" stands in for a title without any, and goes before one of digits only, whose key would
// be Jira-shaped.
func noTicketSlug(title string) string {
	s := strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(translit().Replace(title)), "-"), "-")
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
	case jiraShapedNT.MatchString(noTicketPrefix + s):
		return "item-" + s[:min(len(s), maxSlug-len("item-"))]
	}
	return s
}

// newNoTicketKey picks a new item's key: nt-<slug>, else the first free of nt-<slug>-2, -3…. A key
// is taken while a ledger entry (archived too), space, tmux session (sessionTickets) or file of
// docs_dir has it, so a new key never prefixes the files of another by a hyphen. The caller holds
// the CLI lock.
func (o *ticketOps) newNoTicketKey(title string) (string, error) {
	base := noTicketPrefix + noTicketSlug(title)
	var docNames []string
	for _, name := range dirNames(o.s.cfg.docsDir()) {
		docNames = append(docNames, strings.ToLower(name)) // a case-insensitive file system takes NT-X-brief.md for nt-x-brief.md
	}
	sessions := o.sessionTickets()
	for n := 1; n < 1000; n++ {
		key := base
		if n > 1 {
			key += "-" + strconv.Itoa(n)
		}
		if isNoTicketKey(key) && !o.keyTaken(key, docNames, sessions) {
			return key, nil
		}
	}
	return "", fmt.Errorf("no free key like %s", base)
}

func (o *ticketOps) keyTaken(key string, docNames []string, sessions map[string]bool) bool {
	cfg := o.s.cfg
	for _, path := range []string{filepath.Join(cfg.ticketsDir(), key+".json"), filepath.Join(cfg.ticketsDir(), "archive", key+".json"),
		filepath.Join(cfg.spacesDir(), key)} {
		if _, err := os.Lstat(path); !errors.Is(err, fs.ErrNotExist) {
			return true
		}
	}
	return sessions[key] || slices.ContainsFunc(docNames, func(name string) bool { return strings.HasPrefix(name, key+"-") })
}

// sessionTickets are the tickets of the terminals' tmux sessions: those they are tagged with, and the
// ones sessions of before name, <key>-claude; none when tmux cannot be used.
func (o *ticketOps) sessionTickets() map[string]bool {
	keys := map[string]bool{}
	if o.term.ready() != nil {
		return keys
	}
	list, _ := o.term.sessions()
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

// longerKeys are the known nt- keys that extend key by a hyphen, as nt-fix-login extends nt-fix: the
// names of their files in docs_dir start with key- too. A key is known by its brief, ledger entry or
// space. Jira keys have none.
func longerKeys(key, docsDir, ticketsDir, spacesDir string) []string {
	if !isNoTicketKey(key) {
		return nil
	}
	found := map[string]bool{}
	add := func(k string, ok bool) {
		if ok && k != key && strings.HasPrefix(k, key+"-") && isNoTicketKey(k) {
			found[k] = true
		}
	}
	for _, name := range dirNames(docsDir) {
		add(strings.CutSuffix(name, briefSuffix))
	}
	for _, name := range dirNames(ticketsDir) {
		add(strings.CutSuffix(name, ".json"))
	}
	for _, name := range dirNames(spacesDir) {
		add(name, true)
	}
	return slices.Sorted(maps.Keys(found))
}

func dirNames(dir string) []string {
	ents, _ := os.ReadDir(dir)
	names := make([]string, len(ents))
	for i, e := range ents {
		names[i] = e.Name()
	}
	return names
}
