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
	"log/slog"
	"maps"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// The Jira writes of the agent's cards (agent.go's jira_* actions), which the user applies with a
// click on the Agent tab beside the board, the Today page or a workspace, never the agent itself: POST
// /api/jira/create, /update, /transition, /comment and /link?conv=<conversation>&ref=<proposal>,
// registered with the Jira routes. A route per action, as POST /api/jira/start and /assign are, keeps
// each request's shape fixed and checked on its own; the page names the route after the action. Each
// applies the card the query names, once (applyWrite, agentapply.go): a card applied, being applied
// or dismissed is refused (409 {error}) before anything runs, and how the write went is the card's
// outcome, which the route records itself in words, though the page left. Each takes the card's
// action as a JSON object of its fields alone, action itself, when sent, naming the route's own
// (decodeWrite), and checks every field before twg runs, refusing the request whole (400 {error}) for
// a key that is not Workbench's Jira key pattern, a text past its cap and any value of another shape.
// It runs twg as the Jira routes run it, through the login shell with exec arguments, never a shell's
// words, each value with its option in one argument (twgOpt), the texts as Markdown; twg refusing
// answers 502 {key?, error} in twg's own words (twgFailure), and a server that may not run twg 503
// {error}.
//   - POST /api/jira/create {project, type, summary, description?, parent?, assignee?, priority?,
//     labels?, team?, fields?} creates an issue (twg jira workitem create … --yes -o json): the
//     project is one of the Board's (boardProjectKeys) or one Jira shows the user (twg jira space
//     get), else refused before anything is created; assignee me or an account ID ("none" leaves
//     it to Jira); team default is jira_team, set with an update once the issue exists; fields the
//     custom fields create-metadata names, by id. The To Do lane is read again before the answer,
//     {key, url, project, type, summary, team?, todo?, warning?}, todo saying whether the lane lists
//     the new issue, none when it could not be read, and warning what failed after it was made. --yes
//     because twg 1.3.8's create offers it ("Confirm destructive action") and its help says nowhere
//     when it asks: Workbench runs twg with no terminal, where a confirmation could only fail, and the
//     user's Apply is it.
//   - POST /api/jira/update {key, summary?, description?, assignee?, priority?, add_labels?,
//     remove_labels?, parent?, team?, due?, sprint?, story_points?} changes the fields it names (twg
//     jira workitem update --id): {key, url, changed}.
//   - POST /api/jira/transition {key, to, comment?} moves the issue to the status named through the
//     transitions Jira offers it, as the board's moves do, rather than update --status: it lists them
//     (twg jira workitem transition --id, which only lists without --transition-id), reads the
//     issue's status after the list, as a walk does (walkTo), and makes the one going to that status,
//     else the one so named (pickStatus), with the comment as Markdown, then reads the status again,
//     which the board shows until the ledger reads Jira (noteRead). update --status takes a status or
//     a transition's name alike, so where two transitions reach a status, or a transition is named
//     after another status, which one it makes is twg's guess; the list makes the choice Workbench's,
//     and names what Jira offers when none fits (409). {key, url, from, to, transition?, moved,
//     warning?}: an issue in that status already is left as it is (moved false).
//   - POST /api/jira/comment {key, body} comments on the issue (twg jira workitem comment create): {key,
//     url}.
//   - POST /api/jira/link {key, target, type} links the two issues (twg jira workitem link workitem,
//     key the source), then reads the issue's links back: {key, url, target, type, relation?,
//     warning?}, relation the link as Jira words it from the issue's side, such as blocks.
//
// After a change what was read of the issues it touched is forgotten; an update and a transition have
// the To Do lane fetched again, as Assign to me does.

const (
	maxJiraSummary    = 255      // characters of a summary, as Jira takes it
	maxJiraText       = 32 << 10 // bytes of a description or a comment
	maxJiraLabels     = 20       // labels a create sets, or an update adds or removes
	maxJiraLabel      = 255      // characters of a label, as Jira takes it
	maxJiraName       = 100      // characters of a type, priority, sprint, status or link type
	maxJiraFields     = 20       // custom fields a create sets
	maxJiraFieldValue = 2 << 10  // bytes of a custom field's value, as JSON
	maxJiraFieldDepth = 4        // arrays and objects nested in a custom field's value
	maxStoryPoints    = 1000
	maxWriteBody      = 1 << 20 // bytes of a write route's JSON body, its texts' escapes and all
)

// The values of an assignee, a team, a parent, a due date and a sprint that are no name: yourself,
// none, which clears it, and the team jira_team names.
const (
	jiraMe          = "me"
	jiraNone        = "none"
	jiraTeamDefault = "default"
)

// jiraMarkdown is the format the texts go to twg in.
const jiraMarkdown = "markdown"

// twgOpt is an option of twg's with its value in the one argument, --name=value. twg's root command
// takes its own options, -o, -p, -s and -u among them, wherever they stand on the line, the argument
// after another option's name too, so that a value given apart from its option and starting like
// one of them would go to the root command: a summary "-o json…", a label "-ppersonal". An argument
// that starts --name= it leaves to the command, which takes all after the first = for the value.
func twgOpt(name, value string) string { return "--" + name + "=" + value }

var (
	// jiraProjectRe is a project's key, the part of Workbench's Jira key pattern (jiraKeyRe) before
	// its number.
	jiraProjectRe = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,31}$`)
	// jiraAccountRe is a Jira Cloud account ID as a read gives one: 0123456789abcdef01234567, or
	// 123456:00000000-0000-0000-0000-000000000000.
	jiraAccountRe = regexp.MustCompile(`^[A-Za-z0-9]{1,64}(?::[A-Za-z0-9-]{1,64})?$`)
	// jiraFieldRe is a custom field's id, as create-metadata names one.
	jiraFieldRe = regexp.MustCompile(`^customfield_[0-9]{1,12}$`)
	// jiraNameRe is the name of an issue type, a priority or a link type: letters, digits and spaces,
	// dots, underscores, hyphens and apostrophes, a letter or a digit first.
	jiraNameRe = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} ._'-]*$`)
)

func (j *jiraOps) writeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/jira/create", j.o.handle(j.handleCreate))
	mux.HandleFunc("POST /api/jira/update", j.o.handle(j.handleUpdate))
	mux.HandleFunc("POST /api/jira/transition", j.o.handle(j.handleTransition))
	mux.HandleFunc("POST /api/jira/comment", j.o.handle(j.handleComment))
	mux.HandleFunc("POST /api/jira/link", j.o.handle(j.handleLink))
	mux.HandleFunc("GET /api/jira/names", j.o.handle(j.handleNames))
}

// ---- requests

// writeAction is the action a write's request may name, as the card's proposal carries it.
type writeAction struct {
	Action string `json:"action"`
}

func (a writeAction) actionName() string { return a.Action }

// writeFailed is a write's refusal, or its failure: the issue it names, when it names one, and why.
type writeFailed struct {
	Key   string `json:"key,omitempty"`
	Error string `json:"error"`
}

// writeFailure answers a write refused before its card was claimed.
func writeFailure(w http.ResponseWriter, code int, key string, err error) {
	writeJSONCode(w, code, writeFailed{Key: key, Error: err.Error()})
}

// writeLine checks a one-line text a write sends, name naming it: UTF-8 with no control characters,
// of 1 to max characters once its runs of white space are single spaces, which it answers.
func writeLine(name, s string, max int) (string, error) {
	if !utf8.ValidString(s) || hasControlChar(s) {
		return "", fmt.Errorf("%s must be one line of text", name)
	}
	s = strings.Join(strings.Fields(s), " ")
	switch n := utf8.RuneCountInString(s); {
	case n == 0:
		return "", fmt.Errorf("%s is empty", name)
	case n > max:
		return "", fmt.Errorf("%s is %d characters, at most %d", name, n, max)
	}
	return s, nil
}

// writeText checks a text a write sends as it is, name naming it: UTF-8 with no NULs, not blank, of
// at most max bytes.
func writeText(name, s string, max int) error {
	switch {
	case !utf8.ValidString(s) || strings.ContainsRune(s, 0):
		return fmt.Errorf("%s must be UTF-8 text without NULs", name)
	case strings.TrimSpace(s) == "":
		return fmt.Errorf("%s is empty", name)
	case len(s) > max:
		return fmt.Errorf("%s is %d bytes, at most %d", name, len(s), max)
	}
	return nil
}

// jiraKey checks an issue's key, name naming it: Workbench's Jira key pattern, as it is; its errors
// give the config's example key.
func jiraKey(cfg *config, name, s string) (string, error) {
	s = strings.TrimSpace(s)
	switch {
	case s == "":
		return "", fmt.Errorf("%s is needed: a Jira key such as %s", name, cfg.examples().IssueKey)
	case !jiraKeyRe.MatchString(s):
		return "", fmt.Errorf("%s %q is not a Jira key such as %s", name, s, cfg.examples().IssueKey)
	}
	return s, nil
}

// jiraName checks the name of an issue type, a priority or a link type (jiraNameRe).
func jiraName(name, s string) (string, error) {
	s, err := writeLine(name, s, maxJiraName)
	if err == nil && !jiraNameRe.MatchString(s) {
		err = fmt.Errorf("%s %q is not a name of letters, digits, spaces, dots, dashes and apostrophes", name, s)
	}
	return s, err
}

// jiraAssignee checks an assignee: me, none, or an account ID as a read gives it.
func jiraAssignee(s string) (string, error) {
	switch s = strings.TrimSpace(s); {
	case s == jiraMe || s == jiraNone || jiraAccountRe.MatchString(s):
		return s, nil
	}
	return "", fmt.Errorf("assignee %q is not me, none or a Jira account ID", s)
}

// jiraTeamOf checks a team: default, the team jira_team names; a team's ID or ARI; and with clear,
// none, which takes the team off.
func jiraTeamOf(cfg *config, s string, clear bool) (string, error) {
	switch s = strings.TrimSpace(s); {
	case s == jiraTeamDefault:
		if team := cfg.jiraTeam(); team != "" {
			return team, nil
		}
		return "", errors.New("team default is the team jira_team names, and jira_team is not set")
	case s == jiraNone && clear, teamRe.MatchString(s):
		return s, nil
	}
	if clear {
		return "", fmt.Errorf("team %q is not default, none or a team ID", s)
	}
	return "", fmt.Errorf("team %q is not default or a team ID", s)
}

// jiraLabels checks labels, name naming them: at most maxJiraLabels, each a word of at most
// maxJiraLabel characters with no comma, as twg takes them in a comma-separated list, and no hyphen
// first, as the page takes them; answered so, each once.
func jiraLabels(name string, labels []string) ([]string, error) {
	if len(labels) > maxJiraLabels {
		return nil, fmt.Errorf("%s: %d labels, at most %d", name, len(labels), maxJiraLabels)
	}
	var out []string
	for _, l := range labels {
		switch {
		case l == "" || !utf8.ValidString(l) || strings.ContainsFunc(l, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) || r == ',' }):
			return nil, fmt.Errorf("%s: label %q must be one word, without commas", name, l)
		case strings.HasPrefix(l, "-"):
			return nil, fmt.Errorf("%s: label %q must not start with a hyphen", name, l)
		case utf8.RuneCountInString(l) > maxJiraLabel:
			return nil, fmt.Errorf("%s: label %q is longer than %d characters", name, l, maxJiraLabel)
		case !slices.Contains(out, l):
			out = append(out, l)
		}
	}
	return out, nil
}

// jiraDue checks a due date: YYYY-MM-DD, or none.
func jiraDue(s string) (string, error) {
	s = strings.TrimSpace(s)
	if _, err := time.Parse(time.DateOnly, s); err != nil && s != jiraNone {
		return "", fmt.Errorf("due %q is not a date, YYYY-MM-DD, or none", s)
	}
	return s, nil
}

// jiraFieldsJSON checks a create's custom fields, by id (jiraFieldRe), at most maxJiraFields, each
// value JSON other than null of at most maxJiraFieldValue bytes and maxJiraFieldDepth levels, and
// answers them as one compact JSON object, its keys in order, for --fields-json.
func jiraFieldsJSON(fields map[string]json.RawMessage) (string, error) {
	if len(fields) > maxJiraFields {
		return "", fmt.Errorf("fields: %d custom fields, at most %d", len(fields), maxJiraFields)
	}
	var b bytes.Buffer
	b.WriteByte('{')
	for i, id := range slices.Sorted(maps.Keys(fields)) {
		if !jiraFieldRe.MatchString(id) {
			return "", fmt.Errorf("fields: %q is not a custom field's id, customfield_<number>, as create-metadata names it", id)
		}
		var value bytes.Buffer
		if err := json.Compact(&value, fields[id]); err != nil {
			return "", fmt.Errorf("fields: %s: %w", id, err)
		}
		switch depth, err := jsonDepth(value.Bytes()); {
		case err != nil:
			return "", fmt.Errorf("fields: %s: %w", id, err)
		case value.String() == "null":
			return "", fmt.Errorf("fields: %s has no value", id)
		case value.Len() > maxJiraFieldValue:
			return "", fmt.Errorf("fields: %s's value is %d bytes, at most %d", id, value.Len(), maxJiraFieldValue)
		case depth > maxJiraFieldDepth:
			return "", fmt.Errorf("fields: %s's value nests %d levels, at most %d", id, depth, maxJiraFieldDepth)
		}
		if i > 0 {
			b.WriteByte(',')
		}
		key, _ := json.Marshal(id)
		b.Write(key)
		b.WriteByte(':')
		b.Write(value.Bytes())
	}
	b.WriteByte('}')
	return b.String(), nil
}

// jsonDepth is how deep a JSON value nests its arrays and objects: 0 for a scalar.
func jsonDepth(data []byte) (int, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	depth, deepest := 0, 0
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			return deepest, nil
		}
		if err != nil {
			return 0, err
		}
		switch tok {
		case json.Delim('['), json.Delim('{'):
			depth++
			deepest = max(deepest, depth)
		case json.Delim(']'), json.Delim('}'):
			depth--
		}
	}
}

// ---- create

type jiraCreateRequest struct {
	writeAction
	Project     string                     `json:"project"`
	Type        string                     `json:"type"`
	Summary     string                     `json:"summary"`
	Description string                     `json:"description"`
	Parent      string                     `json:"parent"`
	Assignee    string                     `json:"assignee"`
	Priority    string                     `json:"priority"`
	Labels      []string                   `json:"labels"`
	Team        string                     `json:"team"`
	Fields      map[string]json.RawMessage `json:"fields"`
}

// jiraCreate is a create checked: its project, type, summary, parent and the team it is to get, and
// the arguments of twg's create.
type jiraCreate struct {
	project, typ, summary, parent, team string
	args                                []string
}

// check checks a create, refusing it whole for any field of another shape (writeLine, writeText,
// jiraKey, jiraAssignee, jiraLabels, jiraTeamOf, jiraFieldsJSON), and makes twg's arguments.
func (req jiraCreateRequest) check(cfg *config) (jiraCreate, error) {
	var c jiraCreate
	if c.project = strings.TrimSpace(req.Project); !jiraProjectRe.MatchString(c.project) {
		return c, fmt.Errorf("project %q is not a Jira project's key, such as %s", c.project, cfg.examples().project())
	}
	var err error
	if c.typ, err = jiraName("type", req.Type); err != nil {
		return c, err
	}
	if c.summary, err = writeLine("summary", req.Summary, maxJiraSummary); err != nil {
		return c, err
	}
	c.args = []string{"jira", "workitem", "create", twgOpt("space", c.project), twgOpt("type", c.typ), twgOpt("summary", c.summary)}
	if req.Description != "" {
		if err := writeText("description", req.Description, maxJiraText); err != nil {
			return c, err
		}
		c.args = append(c.args, twgOpt("description", req.Description), twgOpt("description-format", jiraMarkdown))
	}
	if req.Parent != "" {
		if c.parent, err = jiraKey(cfg, "parent", req.Parent); err != nil {
			return c, err
		}
		c.args = append(c.args, twgOpt("parent", c.parent))
	}
	if req.Assignee != "" {
		assignee, err := jiraAssignee(req.Assignee)
		if err != nil {
			return c, err
		}
		if assignee != jiraNone {
			c.args = append(c.args, twgOpt("assignee", assignee))
		}
	}
	if req.Priority != "" {
		priority, err := jiraName("priority", req.Priority)
		if err != nil {
			return c, err
		}
		c.args = append(c.args, twgOpt("priority", priority))
	}
	if req.Labels != nil {
		labels, err := jiraLabels("labels", req.Labels)
		if err != nil {
			return c, err
		}
		if len(labels) > 0 {
			c.args = append(c.args, twgOpt("labels", strings.Join(labels, ",")))
		}
	}
	if req.Team != "" {
		if c.team, err = jiraTeamOf(cfg, req.Team, false); err != nil {
			return c, err
		}
		if field := cfg.jiraFields().Team; field != "" {
			if _, ok := req.Fields[field]; ok {
				return c, fmt.Errorf("fields: %s is the Team field, which team sets", field)
			}
		}
	}
	if len(req.Fields) > 0 {
		fields, err := jiraFieldsJSON(req.Fields)
		if err != nil {
			return c, err
		}
		c.args = append(c.args, twgOpt("fields-json", fields))
	}
	c.args = append(c.args, "--yes", "-o", "json")
	return c, nil
}

// jiraCreated is POST /api/jira/create's answer.
type jiraCreated struct {
	Key     string `json:"key"`
	URL     string `json:"url"`
	Project string `json:"project"`
	Type    string `json:"type"`
	Summary string `json:"summary"`
	Team    string `json:"team,omitempty"` // the team it was given
	Todo    *bool  `json:"todo,omitempty"` // the To Do lane, read again, lists it; none when it could not be read
	Warning string `json:"warning,omitempty"`

	lane string // the To Do lane's name (laneName)
}

// errCreatedNoKey is a create twg made whose answer names no key: the issue exists, unnamed.
var errCreatedNoKey = errors.New("twg jira workitem create went through, but its answer names no issue key: look for the issue in Jira before creating it again")

func (j *jiraOps) handleCreate(w http.ResponseWriter, r *http.Request) {
	applyWrite(w, r, j.o.s, "jira_create", j.create)
}

// create makes the issue a card asks for, as POST /api/jira/create says.
func (j *jiraOps) create(ctx context.Context, body []byte) writeDone {
	req, err := decodeWrite[jiraCreateRequest](body, "jira_create")
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	created, code, err := j.createIssue(ctx, req)
	if err != nil {
		return writeFail(code, "", err)
	}
	return writeOK(created, created.outcome())
}

// createIssue makes the issue req asks for, as POST /api/jira/create says, for that route and for a
// stack's split (stacksplit.go); a refusal or failure comes with its HTTP status.
func (j *jiraOps) createIssue(ctx context.Context, req jiraCreateRequest) (jiraCreated, int, error) {
	c, err := req.check(j.o.s.cfg)
	if err != nil {
		return jiraCreated{}, http.StatusBadRequest, err
	}
	if !j.enabled() {
		return jiraCreated{}, http.StatusServiceUnavailable, errJiraOff
	}
	if err := j.checkProject(ctx, c.project); err != nil {
		return jiraCreated{}, http.StatusBadRequest, err
	}
	out, err := j.twg(ctx, c.args...)
	if err != nil {
		return jiraCreated{}, http.StatusBadGateway, err
	}
	raw, _ := twgResult(out)
	key := createdKey(raw, c.project, c.parent)
	slog.Info("jira write", "action", "create", "project", c.project, "key", key)
	if key == "" {
		_ = j.fetchTodo(ctx)
		return jiraCreated{}, http.StatusBadGateway, errCreatedNoKey
	}
	created := jiraCreated{Key: key, Project: c.project, Type: c.typ, Summary: c.summary, lane: j.o.s.cfg.jiraWorkflow().laneName(statusTodo)}
	var warnings []string
	if c.team != "" {
		if _, err := j.twg(ctx, "jira", "workitem", "update", twgOpt("id", key), twgOpt("team", c.team)); err != nil {
			warnings = append(warnings, "created "+key+", but could not set its team: "+err.Error())
		} else {
			created.Team = c.team
		}
	}
	if err := j.fetchTodo(ctx); err != nil {
		warnings = append(warnings, "the "+created.lane+" lane could not be read again: "+err.Error())
	} else {
		listed := j.inTodo(key)
		created.Todo = &listed
	}
	created.URL, created.Warning = j.browseURL(ctx, key), joinWarnings(warnings)
	return created, http.StatusOK, nil
}

// outcome words a create for its card and the agent: the key made, whether the To Do lane lists it,
// by its name, the generic one where the create left none, what went wrong once it was made, and its
// address last.
func (c jiraCreated) outcome() string {
	lane := cmp.Or(c.lane, workflow{}.laneName(statusTodo))
	s := "Created " + c.Key
	switch {
	case c.Todo == nil:
	case *c.Todo:
		s += ", in " + lane
	default:
		s += ", which " + lane + " does not list"
	}
	if c.Warning != "" {
		s += "; " + strings.TrimPrefix(c.Warning, "created "+c.Key+", but ")
	}
	if c.URL != "" {
		s += ": " + c.URL
	}
	return s
}

// inTodo reports whether the To Do lane fetched last lists an issue.
func (j *jiraOps) inTodo(key string) bool {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.todo != nil && slices.ContainsFunc(j.todo.Issues, func(i todoIssue) bool { return i.Key == key })
}

// joinWarnings joins what went wrong after a write went through, a clause each.
func joinWarnings(warnings []string) string {
	for i, s := range warnings {
		warnings[i] = strings.TrimRight(s, ". ")
	}
	return strings.Join(warnings, "; ")
}

// createdKey is the key of the issue twg's create answered in project: its result's data, or the
// issue that holds, alone or first of a list; else, as twg's help gives no shape of its answer, the
// first key field anywhere in it naming an issue of project, parent aside; "" when it names none.
func createdKey(raw []byte, project, parent string) string {
	if issues, err := twgIssues(raw); err == nil {
		for _, i := range issues {
			if jiraKeyRe.MatchString(i.Key) {
				return i.Key
			}
		}
	}
	res, _ := decodeLoose[struct {
		Data struct {
			Issue    *twgIssue `json:"issue"`
			Workitem *twgIssue `json:"workitem"`
		} `json:"data"`
	}](raw)
	for _, i := range []*twgIssue{res.Data.Issue, res.Data.Workitem} {
		if i != nil && jiraKeyRe.MatchString(i.Key) {
			return i.Key
		}
	}
	return keyField(raw, func(key string) bool {
		p, _ := splitKey(key)
		return p == project && key != parent && jiraKeyRe.MatchString(key)
	})
}

// keyField is the first string of a field named key or issueKey in a JSON document, in its order,
// that ok takes; "" for none.
func keyField(raw []byte, ok func(string) bool) string {
	dec := json.NewDecoder(bytes.NewReader(raw))
	var stack []bool // per open container: an object whose next token is a field's name
	named := ""      // the field whose value comes next
	for {
		tok, err := dec.Token()
		if err != nil {
			return ""
		}
		inObject := len(stack) > 0 && stack[len(stack)-1]
		switch t := tok.(type) {
		case json.Delim:
			if t == '{' || t == '[' {
				stack = append(stack, t == '{')
			} else {
				stack = stack[:len(stack)-1]
			}
			named = ""
			continue
		case string:
			if inObject && named == "" {
				named = t
				continue
			}
			if (strings.EqualFold(named, "key") || strings.EqualFold(named, "issueKey")) && ok(t) {
				return t
			}
		}
		named = ""
	}
}

// spaceKey is the key of the project twg jira space get answered: its data's, or its data's
// project's; "" when it names none.
func spaceKey(raw []byte) string {
	res, _ := decodeLoose[struct {
		Data struct {
			Key     string `json:"key"`
			Project struct {
				Key string `json:"key"`
			} `json:"project"`
		} `json:"data"`
	}](raw)
	return cmp.Or(res.Data.Key, res.Data.Project.Key)
}

// projectKeys are the keys of the projects JQL values name, as todoProjects and boardProjects give
// them, bare or quoted, each once and in order; a name or an ID is no key, and left out.
func projectKeys(values []string) []string {
	var keys []string
	for _, v := range values {
		if s, err := strconv.Unquote(v); err == nil {
			v = s
		}
		if v = strings.ToUpper(v); jiraProjectRe.MatchString(v) {
			keys = append(keys, v)
		}
	}
	slices.Sort(keys)
	return slices.Compact(keys)
}

// boardProjectKeys are the Board's Jira projects, by key: those jira_todo_jql holds the To Do lane to,
// named by their keys (todoProjects), and those of the issues the lane and the hierarchy hold
// (boardProjects) and of the ledger's Jira tickets.
func (j *jiraOps) boardProjectKeys() []string {
	keys := projectKeys(slices.Concat(todoProjects(j.o.s.cfg.jiraTodoJQL()), j.boardProjects()))
	var l ledger
	for _, t := range l.read(j.o.s.cfg.ticketsDir()) {
		if jiraKeyRe.MatchString(t.Key) {
			project, _ := splitKey(t.Key)
			keys = append(keys, project)
		}
	}
	slices.Sort(keys)
	return slices.Compact(keys)
}

// createProjects are where a new issue the agent proposes goes: by default, main, the projects the
// Board's own searches are held to (searchScope), those jira_todo_jql holds the To Do lane to, else
// those of the issues Jira answered for the board; others are the rest of the Board's
// (boardProjectKeys), which the user may mean.
func (j *jiraOps) createProjects() (main, others []string) {
	scope, _ := j.searchScope()
	main = projectKeys(scope)
	for _, key := range j.boardProjectKeys() {
		if !slices.Contains(main, key) {
			others = append(others, key)
		}
	}
	return main, others
}

// checkProject lets a create go to a project the user can see in Jira: one of the Board's
// (boardProjectKeys) at once, another once Jira shows it (twg jira space get), so that the user may
// name one; anything else is refused before anything is created.
func (j *jiraOps) checkProject(ctx context.Context, project string) error {
	if slices.Contains(j.boardProjectKeys(), project) {
		return nil
	}
	raw, err := j.twgJSON(ctx, "jira", "space", "get", project, "-o", "json")
	if err == nil {
		key := spaceKey(raw)
		if key == "" || strings.EqualFold(key, project) {
			return nil
		}
		err = fmt.Errorf("twg jira space get answered %s", key)
	}
	return fmt.Errorf("%s is not a project of the Board, and Jira shows you no such project: %w", project, err)
}

// browseURL is an issue's web page: the one Workbench read of it (knownURL), else on jira_rest's site,
// else as Jira answers a read of the issue; "" when nothing tells it.
func (j *jiraOps) browseURL(ctx context.Context, key string) string {
	if u := j.knownURL(key); u != "" {
		return u
	}
	if rc := j.o.s.cfg.jiraREST(); rc != nil {
		return "https://" + rc.Site + "/browse/" + key
	}
	if i, err := j.getIssue(ctx, key, "status"); err == nil {
		return issueURL(i)
	}
	return ""
}

// knownURL is an issue's page as the To Do lane read it, else on the site of an issue Workbench read
// before: the lane's, the hierarchy's or the drawer's.
func (j *jiraOps) knownURL(key string) string {
	j.mu.Lock()
	defer j.mu.Unlock()
	type read struct{ key, url string }
	var reads []read
	if j.todo != nil {
		for _, i := range j.todo.Issues {
			if i.Key == key && i.URL != "" {
				return i.URL
			}
			reads = append(reads, read{i.Key, i.URL})
		}
	}
	if j.tree != nil {
		for _, k := range slices.Sorted(maps.Keys(j.tree.Nodes)) {
			reads = append(reads, read{k, j.tree.Nodes[k].URL})
		}
	}
	for _, k := range slices.Sorted(maps.Keys(j.issues)) {
		if i := j.issues[k].issue; i != nil {
			reads = append(reads, read{i.Key, i.URL})
		}
	}
	for _, r := range reads {
		if u := siblingURL(r.url, r.key, key); r.key != "" && u != "" {
			return u
		}
	}
	return ""
}

// ---- update

type jiraUpdateRequest struct {
	writeAction
	Key          string   `json:"key"`
	Summary      *string  `json:"summary"`
	Description  *string  `json:"description"`
	Assignee     *string  `json:"assignee"`
	Priority     *string  `json:"priority"`
	AddLabels    []string `json:"add_labels"`
	RemoveLabels []string `json:"remove_labels"`
	Parent       *string  `json:"parent"`
	Team         *string  `json:"team"`
	Due          *string  `json:"due"`
	Sprint       *string  `json:"sprint"`
	StoryPoints  *float64 `json:"story_points"`
}

// jiraUpdate is an update checked: its issue, twg's arguments, the fields they change, by the
// request's names, labels once for both lists, and in words, as the card's title says them.
type jiraUpdate struct {
	key                   string
	args, changed, change []string
}

// check checks an update, refusing it whole for any field of another shape, or for changing nothing,
// and makes twg's arguments; name gives the name Workbench read of a person or a team, by kind and
// ID, for the words, "" for none read.
func (req jiraUpdateRequest) check(cfg *config, name func(kind, id string) string) (jiraUpdate, error) {
	var u jiraUpdate
	var err error
	if u.key, err = jiraKey(cfg, "key", req.Key); err != nil {
		return u, err
	}
	u.args = []string{"jira", "workitem", "update", twgOpt("id", u.key)}
	set := func(field, option, value, words string) {
		u.args = append(u.args, twgOpt(option, value))
		if !slices.Contains(u.changed, field) {
			u.changed = append(u.changed, field)
		}
		u.change = append(u.change, words)
	}
	if req.Summary != nil {
		summary, err := writeLine("summary", *req.Summary, maxJiraSummary)
		if err != nil {
			return u, err
		}
		set("summary", "summary", summary, "summary")
	}
	if req.Description != nil {
		if err := writeText("description", *req.Description, maxJiraText); err != nil {
			return u, err
		}
		set("description", "description", *req.Description, "description")
		u.args = append(u.args, twgOpt("description-format", jiraMarkdown))
	}
	if req.Assignee != nil {
		assignee, err := jiraAssignee(*req.Assignee)
		if err != nil {
			return u, err
		}
		words := "assign to " + cmp.Or(name(jiraNameAccount, assignee), "an account Workbench could not name ("+assignee+")")
		switch assignee {
		case jiraMe:
			words = "assign to you"
		case jiraNone:
			words = "unassign"
		}
		set("assignee", "assignee", assignee, words)
	}
	if req.Priority != nil {
		priority, err := jiraName("priority", *req.Priority)
		if err != nil {
			return u, err
		}
		set("priority", "priority", priority, "priority "+priority)
	}
	add, err := jiraLabels("add_labels", req.AddLabels)
	if err != nil {
		return u, err
	}
	remove, err := jiraLabels("remove_labels", req.RemoveLabels)
	if err != nil {
		return u, err
	}
	if i := slices.IndexFunc(add, func(l string) bool { return slices.Contains(remove, l) }); i >= 0 {
		return u, fmt.Errorf("label %q is both added and removed", add[i])
	}
	if len(add) > 0 {
		set("labels", "add-labels", strings.Join(add, ","), labelsWords("+", add))
	}
	if len(remove) > 0 {
		set("labels", "remove-labels", strings.Join(remove, ","), labelsWords("−", remove))
	}
	if req.Parent != nil {
		parent := strings.TrimSpace(*req.Parent)
		words := "no parent"
		if parent != jiraNone {
			if parent, err = jiraKey(cfg, "parent", parent); err != nil {
				return u, err
			}
			if parent == u.key {
				return u, fmt.Errorf("parent: %s cannot be its own parent", u.key)
			}
			words = "parent " + parent
		}
		set("parent", "parent", parent, words)
	}
	if req.Team != nil {
		team, err := jiraTeamOf(cfg, *req.Team, true)
		if err != nil {
			return u, err
		}
		words := "team: a team Workbench could not name (" + team + ")"
		switch named := name(jiraNameTeam, team); {
		case team == jiraNone:
			words = "no team"
		case named != "":
			words = "team " + named
		case strings.TrimSpace(*req.Team) == jiraTeamDefault:
			words = "jira_team's team"
		}
		set("team", "team", team, words)
	}
	if req.Due != nil {
		due, err := jiraDue(*req.Due)
		if err != nil {
			return u, err
		}
		words := "due " + due
		if due == jiraNone {
			words = "no due date"
		}
		set("due", "due-date", due, words)
	}
	if req.Sprint != nil {
		sprint, err := writeLine("sprint", *req.Sprint, maxJiraName)
		if err == nil && strings.HasPrefix(sprint, "-") {
			err = fmt.Errorf("sprint %q must not start with a hyphen", sprint)
		}
		if err != nil {
			return u, err
		}
		words := "sprint " + sprint
		if sprint == jiraNone {
			words = "no sprint"
		}
		set("sprint", "sprint", sprint, words)
	}
	if req.StoryPoints != nil {
		points := *req.StoryPoints
		if math.IsNaN(points) || points < 0 || points > maxStoryPoints {
			return u, fmt.Errorf("story_points %v is not a number from 0 to %d", points, maxStoryPoints)
		}
		n := strconv.FormatFloat(points, 'f', -1, 64)
		words := n + " story points"
		if points == 1 {
			words = n + " story point"
		}
		set("story_points", "story-points", n, words)
	}
	if len(u.changed) == 0 {
		return u, errors.New("nothing to change: name at least one field besides key")
	}
	return u, nil
}

// labelsWords words labels added (+) or removed (−): "+ label ui", "− labels wip, old".
func labelsWords(sign string, labels []string) string {
	if len(labels) == 1 {
		return sign + " label " + labels[0]
	}
	return sign + " labels " + strings.Join(labels, ", ")
}

// jiraUpdated is POST /api/jira/update's answer: the issue and the fields changed.
type jiraUpdated struct {
	Key     string   `json:"key"`
	URL     string   `json:"url"`
	Changed []string `json:"changed"`
}

func (j *jiraOps) handleUpdate(w http.ResponseWriter, r *http.Request) {
	applyWrite(w, r, j.o.s, "jira_update", j.update)
}

// update changes the fields a card names, as POST /api/jira/update says.
func (j *jiraOps) update(ctx context.Context, body []byte) writeDone {
	req, err := decodeWrite[jiraUpdateRequest](body, "jira_update")
	var u jiraUpdate
	if err == nil {
		u, err = req.check(j.o.s.cfg, j.knownName)
	}
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	if !j.enabled() {
		return writeFail(http.StatusServiceUnavailable, "", errJiraOff)
	}
	_, err = j.twg(ctx, u.args...)
	j.changed(u.key)
	if err != nil {
		return writeFail(http.StatusBadGateway, u.key, err)
	}
	slog.Info("jira write", "action", "update", "key", u.key, "changed", u.changed)
	return writeOK(jiraUpdated{Key: u.key, URL: j.browseURL(ctx, u.key), Changed: u.changed}, "Updated "+u.key+": "+strings.Join(u.change, ", "))
}

// ---- transition

type jiraTransitionRequest struct {
	writeAction
	Key     string `json:"key"`
	To      string `json:"to"`
	Comment string `json:"comment"`
}

// jiraTransitioned is POST /api/jira/transition's answer: the status the issue was in and the one it
// is in, as Jira said them, the transition made, whether it moved, and what went wrong after.
type jiraTransitioned struct {
	Key        string `json:"key"`
	URL        string `json:"url"`
	From       string `json:"from"`
	To         string `json:"to"`
	Transition string `json:"transition,omitempty"`
	Moved      bool   `json:"moved"`
	Warning    string `json:"warning,omitempty"`
}

func (j *jiraOps) handleTransition(w http.ResponseWriter, r *http.Request) {
	applyWrite(w, r, j.o.s, "jira_transition", j.transition)
}

// transition moves the issue a card names, as POST /api/jira/transition says.
func (j *jiraOps) transition(ctx context.Context, body []byte) writeDone {
	req, err := decodeWrite[jiraTransitionRequest](body, "jira_transition")
	var key, to string
	if err == nil {
		key, err = jiraKey(j.o.s.cfg, "key", req.Key)
	}
	if err == nil {
		to, err = writeLine("to", req.To, maxJiraName)
	}
	if err == nil && req.Comment != "" {
		err = writeText("comment", req.Comment, maxJiraText)
	}
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	if !j.enabled() {
		return writeFail(http.StatusServiceUnavailable, "", errJiraOff)
	}
	code, answer, err := j.transitionTo(ctx, key, to, req.Comment)
	if err != nil {
		return writeFail(code, key, err)
	}
	return writeOK(answer, answer.outcome())
}

// outcome words a transition for its card and the agent: where the issue went, from where, and what
// went wrong after, or that it was there already.
func (t jiraTransitioned) outcome() string {
	if !t.Moved {
		if t.Warning != "" {
			return upperFirst(t.Warning)
		}
		return t.Key + " is " + t.To + " already, so it was not moved"
	}
	s := "Moved " + t.Key
	if t.From != "" {
		s += " from " + t.From
	}
	s += " to " + t.To + " in Jira"
	if t.Warning != "" {
		s += "; " + t.Warning
	}
	return s
}

// transitionTo moves an issue to the status named, as POST /api/jira/transition says, answering the
// route's answer, or its status code and error.
func (j *jiraOps) transitionTo(ctx context.Context, key, to, comment string) (int, jiraTransitioned, error) {
	raw, listErr := j.twgJSON(ctx, "jira", "workitem", "transition", twgOpt("id", key), "-o", "json")
	issue, err := j.getIssue(ctx, key, "status")
	if err != nil {
		return http.StatusBadGateway, jiraTransitioned{}, err
	}
	from := issue.Status.name()
	j.noteRead(key, issue.Status)
	answer := jiraTransitioned{Key: key, URL: cmp.Or(issueURL(issue), j.knownURL(key)), From: from, To: from}
	if sameStatus(from, to) {
		if comment != "" {
			answer.Warning = fmt.Sprintf("%s is %s already, so it was not moved, and the comment, which goes with a move, was not posted", key, from)
		}
		return http.StatusOK, answer, nil
	}
	if listErr != nil {
		return http.StatusBadGateway, jiraTransitioned{}, listErr
	}
	list, err := parseTransitions(raw)
	if err != nil {
		return http.StatusBadGateway, jiraTransitioned{}, fmt.Errorf("twg jira workitem transition: %w", err)
	}
	t, ok := pickStatus(list, to)
	if !ok {
		return http.StatusConflict, jiraTransitioned{}, fmt.Errorf("no transition to %s for %s from %s; Jira offers %s", to, key, from, offered(list))
	}
	move := []string{"jira", "workitem", "transition", twgOpt("id", key), twgOpt("transition-id", t.ID)}
	if comment != "" {
		move = append(move, twgOpt("transition-comment", comment), twgOpt("transition-comment-format", jiraMarkdown))
	}
	_, err = j.twg(ctx, move...)
	j.changed(key)
	if err != nil {
		return http.StatusBadGateway, jiraTransitioned{}, err
	}
	slog.Info("jira write", "action", "transition", "key", key, "from", from, "transition", t.Name)
	answer.Transition, answer.Moved, answer.To = t.Name, true, t.leadsTo()
	if moved, err := j.getIssue(ctx, key, "status"); err != nil {
		answer.Warning = fmt.Sprintf("moved by %s, but reading %s's status again failed: %v", t.Name, key, err)
	} else {
		answer.To = moved.Status.name()
		j.noteRead(key, moved.Status)
	}
	return http.StatusOK, answer, nil
}

// pickStatus chooses the transition to the status named: the one whose target status it is, else
// the one so named, ignoring case and the spaces around.
func pickStatus(list []twgTransition, status string) (twgTransition, bool) {
	return pickTransition(list, []func(twgTransition) bool{
		func(t twgTransition) bool { return t.target() != "" && sameStatus(t.target(), status) },
		func(t twgTransition) bool { return sameStatus(t.Name, status) },
	})
}

// offered names the transitions of a list, each with the status it goes to: Done (to Done).
func offered(list []twgTransition) string {
	var names []string
	for _, t := range list {
		name := t.Name
		if target := t.target(); target != "" {
			name += " (to " + target + ")"
		}
		names = append(names, name)
	}
	return cmp.Or(andList(names), "none")
}

// ---- comment

type jiraCommentRequest struct {
	writeAction
	Key  string `json:"key"`
	Body string `json:"body"`
}

// jiraWritten is the answer of a write that changed an issue: the issue.
type jiraWritten struct {
	Key string `json:"key"`
	URL string `json:"url"`
}

func (j *jiraOps) handleComment(w http.ResponseWriter, r *http.Request) {
	applyWrite(w, r, j.o.s, "jira_comment", j.comment)
}

// comment comments on the issue a card names, as POST /api/jira/comment says.
func (j *jiraOps) comment(ctx context.Context, body []byte) writeDone {
	req, err := decodeWrite[jiraCommentRequest](body, "jira_comment")
	var key string
	if err == nil {
		key, err = jiraKey(j.o.s.cfg, "key", req.Key)
	}
	if err == nil {
		err = writeText("body", req.Body, maxJiraText)
	}
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	if !j.enabled() {
		return writeFail(http.StatusServiceUnavailable, "", errJiraOff)
	}
	_, err = j.twg(ctx, "jira", "workitem", "comment", "create", twgOpt("issue-id", key), twgOpt("body", req.Body), twgOpt("body-format", jiraMarkdown))
	j.forget(key)
	if err != nil {
		return writeFail(http.StatusBadGateway, key, err)
	}
	slog.Info("jira write", "action", "comment", "key", key)
	return writeOK(jiraWritten{Key: key, URL: j.browseURL(ctx, key)}, "Commented on "+key)
}

// ---- link

type jiraLinkRequest struct {
	writeAction
	Key    string `json:"key"`
	Target string `json:"target"`
	Type   string `json:"type"`
}

// jiraLinked is POST /api/jira/link's answer: the link made, and how Jira words it from the issue's
// side once read back.
type jiraLinked struct {
	Key      string `json:"key"`
	URL      string `json:"url"`
	Target   string `json:"target"`
	Type     string `json:"type"`
	Relation string `json:"relation,omitempty"`
	Warning  string `json:"warning,omitempty"`
}

// check checks a link: two issues' keys, not the same, and a link type's name or ID.
func (req jiraLinkRequest) check(cfg *config) (key, target, typ string, err error) {
	if key, err = jiraKey(cfg, "key", req.Key); err != nil {
		return "", "", "", err
	}
	if target, err = jiraKey(cfg, "target", req.Target); err != nil {
		return "", "", "", err
	}
	if target == key {
		return "", "", "", fmt.Errorf("cannot link %s to itself", key)
	}
	if strings.TrimSpace(req.Type) == "" {
		return "", "", "", errors.New("type is needed: a link type's name, such as Relates or Blocks")
	}
	typ, err = jiraName("type", req.Type)
	return key, target, typ, err
}

func (j *jiraOps) handleLink(w http.ResponseWriter, r *http.Request) {
	applyWrite(w, r, j.o.s, "jira_link", j.link)
}

// link links the issues a card names, as POST /api/jira/link says.
func (j *jiraOps) link(ctx context.Context, body []byte) writeDone {
	req, err := decodeWrite[jiraLinkRequest](body, "jira_link")
	var key, target, typ string
	if err == nil {
		key, target, typ, err = req.check(j.o.s.cfg)
	}
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	if !j.enabled() {
		return writeFail(http.StatusServiceUnavailable, "", errJiraOff)
	}
	_, err = j.twg(ctx, "jira", "workitem", "link", "workitem", twgOpt("id", key), twgOpt("target-id", target), twgOpt("link-type-id", typ))
	j.forget(key)
	j.forget(target)
	if err != nil {
		return writeFail(http.StatusBadGateway, key, err)
	}
	slog.Info("jira write", "action", "link", "key", key, "target", target, "type", typ)
	answer := jiraLinked{Key: key, Target: target, Type: typ}
	issue, err := j.getIssue(ctx, key, "issuelinks")
	switch {
	case err != nil:
		answer.Warning = fmt.Sprintf("linked, but reading %s's links back failed: %v", key, err)
	default:
		answer.URL, answer.Relation = issueURL(issue), linkRelation(issue, target, typ)
		if answer.Relation == "" {
			answer.Warning = fmt.Sprintf("linked, but Jira shows no link from %s to %s yet", key, target)
		}
	}
	if answer.URL == "" {
		answer.URL = j.browseURL(ctx, key)
	}
	return writeOK(answer, answer.outcome())
}

// outcome words a link for its card and the agent, as Jira words it from the issue's side when it was
// read back, else as its type reads.
func (l jiraLinked) outcome() string {
	s := "Linked " + l.Key + ": " + cmp.Or(l.Relation, linkPhrase(l.Type)) + " " + l.Target
	if l.Warning != "" {
		s += "; " + l.Warning
	}
	return s
}

// linkPhrase is how a link of a type reads from the issue's side where Jira's words are not known:
// relates to, duplicates and clones for the types whose names are no verb, the others' names.
func linkPhrase(typ string) string {
	switch t := strings.ToLower(typ); t {
	case "relates":
		return "relates to"
	case "duplicate":
		return "duplicates"
	case "cloners":
		return "clones"
	default:
		return t
	}
}

// linkRelation is how an issue's links word its link to target from its side, such as blocks: the
// link of the type named, else the first to target; "" for none.
func linkRelation(issue twgIssue, target, typ string) string {
	relation := ""
	for _, l := range issue.IssueLinks {
		link, ok := linkView(l)
		if !ok || link.Key != target {
			continue
		}
		if l.Type != nil && strings.EqualFold(l.Type.Name, typ) {
			return link.Type
		}
		relation = cmp.Or(relation, link.Type)
	}
	return relation
}
