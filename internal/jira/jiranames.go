//go:build darwin || linux

package jira

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
)

// GET /api/jira/names?account=<ID>&team=<ID|default>&project=<KEY>&type=<name>: the names Jira gives
// the people, the teams and the custom fields that the cards of the agent's writes name by ID, so
// that a card says before Apply who gets an issue and what it sets (agentutil.js), as an update's
// outcome does (jirawrite.go): {accounts: {ID: name}, teams: {ID: name}, fields: {customfield_…:
// {name, values?: {ID: name}}}, errors?: [why a lookup failed]}, a lookup that failed left out. A
// person is read with twg user get, a team with twg teams get by its ARI, default being jira_team's,
// and a type's custom fields with twg jira workitem field create-metadata; what a read found is kept
// jiraNameTTL, a failure jiraNameErrTTL. A request names at most jiraNamesMax people and teams, and
// one project's type, each in the shape the writes take, else it is refused (400); a server that may
// not run twg answers 503.

const (
	jiraNameTTL    = time.Hour
	jiraNameErrTTL = 30 * time.Second
	jiraNamesMax   = 10
)

// The kinds of names GET /api/jira/names reads.
const (
	jiraNameAccount = "account"
	JiraNameTeam    = "team"
	jiraNameFields  = "fields"
)

// jiraField is a custom field as create-metadata names it: its name, and the names of the values it
// allows, by their IDs.
type jiraField struct {
	Name   string            `json:"name"`
	Values map[string]string `json:"values,omitempty"`
}

// jiraNameKept is what a read of a name found, and when: a person's or a team's name, a type's custom
// fields, or why it failed.
type jiraNameKept struct {
	at     time.Time
	name   string
	fields map[string]jiraField
	err    string
}

// jiraNames is GET /api/jira/names's answer.
type jiraNames struct {
	Accounts map[string]string    `json:"accounts"`
	Teams    map[string]string    `json:"teams"`
	Fields   map[string]jiraField `json:"fields"`
	Errors   []string             `json:"errors,omitempty"`
}

func (j *JiraOps) handleNames(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	accounts, teams := q["account"], q["team"]
	project, typ := strings.TrimSpace(q.Get("project")), q.Get("type")
	err := func() error {
		switch {
		case len(accounts)+len(teams) > jiraNamesMax:
			return fmt.Errorf("name at most %d people and teams", jiraNamesMax)
		case (project == "") != (typ == ""):
			return errors.New("name a project and an issue type together")
		case project != "" && !jiraProjectRe.MatchString(project):
			return fmt.Errorf("project %q is not a Jira project's key, such as %s", project, j.o.S.Cfg.EffectiveExamples().Project())
		}
		for _, a := range accounts {
			if a == jiraMe || a == jiraNone || !jiraAccountRe.MatchString(a) {
				return fmt.Errorf("account %q is not a Jira account ID", a)
			}
		}
		for _, t := range teams {
			if t != jiraTeamDefault && !config.TeamRe.MatchString(t) {
				return fmt.Errorf("team %q is not default or a team ID", t)
			}
		}
		if typ != "" {
			_, err := jiraName("type", typ)
			return err
		}
		return nil
	}()
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if !j.Enabled() {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, ErrJiraOff)
		return
	}
	out := jiraNames{Accounts: map[string]string{}, Teams: map[string]string{}, Fields: map[string]jiraField{}}
	var mu sync.Mutex
	failed := func(err error) {
		mu.Lock()
		defer mu.Unlock()
		out.Errors = append(out.Errors, err.Error())
	}
	var wg sync.WaitGroup
	for _, a := range accounts {
		wg.Go(func() {
			name, err := j.NameOf(r.Context(), jiraNameAccount, a)
			if err != nil {
				failed(err)
				return
			}
			mu.Lock()
			out.Accounts[a] = name
			mu.Unlock()
		})
	}
	for _, t := range teams {
		wg.Go(func() {
			id := t
			if t == jiraTeamDefault {
				if id = j.o.S.Cfg.EffectiveJiraTeam(); id == "" {
					failed(errors.New("team default is the team jira_team names, and jira_team is not set"))
					return
				}
			}
			name, err := j.NameOf(r.Context(), JiraNameTeam, id)
			if err != nil {
				failed(err)
				return
			}
			mu.Lock()
			out.Teams[t] = name
			mu.Unlock()
		})
	}
	if project != "" {
		wg.Go(func() {
			fields, err := j.fieldsOf(r.Context(), project, typ)
			if err != nil {
				failed(err)
				return
			}
			mu.Lock()
			out.Fields = fields
			mu.Unlock()
		})
	}
	wg.Wait()
	httpx.WriteJSON(w, out)
}

// keptName is what a read of a name, by kind and ID, found while it is current.
func (j *JiraOps) keptName(key string) (jiraNameKept, bool) {
	j.Mu.Lock()
	defer j.Mu.Unlock()
	k, ok := j.names[key]
	ttl := jiraNameTTL
	if k.err != "" {
		ttl = jiraNameErrTTL
	}
	return k, ok && j.Now().Sub(k.at) < ttl
}

func (j *JiraOps) keepName(key string, k jiraNameKept) {
	j.Mu.Lock()
	defer j.Mu.Unlock()
	k.at = j.Now()
	j.names[key] = k
}

// knownName is the name Workbench read of a person or a team, by kind and ID; "" for none read.
func (j *JiraOps) knownName(kind, id string) string {
	k, ok := j.keptName(kind + " " + id)
	if !ok {
		return ""
	}
	return k.name
}

// NameOf is a person's or a team's name, by kind and ID, kept or read with twg.
func (j *JiraOps) NameOf(ctx context.Context, kind, id string) (string, error) {
	key := kind + " " + id
	if k, ok := j.keptName(key); ok {
		if k.err != "" {
			return "", errors.New(k.err)
		}
		return k.name, nil
	}
	var raw []byte
	var err error
	var name string
	switch kind {
	case jiraNameAccount:
		if raw, err = j.twgJSON(ctx, "user", "get", twgOpt("account-id", id), "-o", "json"); err == nil {
			name = personName(raw)
		}
	case JiraNameTeam:
		if raw, err = j.twgJSON(ctx, "teams", "get", teamARI(id), "-o", "json"); err == nil {
			name = teamName(raw)
		}
	}
	if err == nil && name == "" {
		err = fmt.Errorf("Jira names no %s %s", kind, id)
	}
	k := jiraNameKept{name: name}
	if err != nil {
		k.err = err.Error()
	}
	j.keepName(key, k)
	return name, err
}

// fieldsOf are the custom fields of a project's issue type, kept or read with twg's create-metadata.
func (j *JiraOps) fieldsOf(ctx context.Context, project, typ string) (map[string]jiraField, error) {
	key := jiraNameFields + " " + project + " " + typ
	if k, ok := j.keptName(key); ok {
		if k.err != "" {
			return nil, errors.New(k.err)
		}
		return k.fields, nil
	}
	raw, err := j.twgJSON(ctx, "jira", "workitem", "field", "create-metadata", twgOpt("space", project), twgOpt("type", typ), "-o", "json")
	k := jiraNameKept{}
	if err == nil {
		k.fields = metadataFields(raw)
	} else {
		k.err = err.Error()
	}
	j.keepName(key, k)
	return k.fields, err
}

// teamARI is a team's ARI, which twg teams get takes, of its ID or its ARI.
func teamARI(id string) string {
	if strings.HasPrefix(id, "ari:") {
		return id
	}
	return "ari:cloud:identity::team/" + id
}

// personName is the name twg user get answered: its data's, or its data's user's.
func personName(raw []byte) string {
	res, _ := httpx.DecodeLoose[struct {
		Data struct {
			Name        string `json:"name"`
			DisplayName string `json:"displayName"`
			User        *struct {
				Name        string `json:"name"`
				DisplayName string `json:"displayName"`
			} `json:"user"`
		} `json:"data"`
	}](raw)
	d := res.Data
	name := cmp.Or(d.Name, d.DisplayName)
	if d.User != nil {
		name = cmp.Or(name, d.User.Name, d.User.DisplayName)
	}
	return strings.TrimSpace(name)
}

// teamName is the name twg teams get answered: its data's, the first of a list's, or of a list of
// teams in its data.
func teamName(raw []byte) string {
	type team struct {
		DisplayName string `json:"displayName"`
		Name        string `json:"name"`
	}
	res, _ := httpx.DecodeLoose[struct {
		Data json.RawMessage `json:"data"`
	}](raw)
	var one team
	var many []team
	var held struct {
		Teams []team `json:"teams"`
		Items []team `json:"items"`
	}
	data := bytes.TrimSpace(res.Data)
	switch {
	case json.Unmarshal(data, &many) == nil && len(many) > 0:
		one = many[0]
	case json.Unmarshal(data, &held) == nil && len(held.Teams)+len(held.Items) > 0:
		one = append(held.Teams, held.Items...)[0]
	default:
		_ = json.Unmarshal(data, &one)
	}
	return strings.TrimSpace(cmp.Or(one.DisplayName, one.Name))
}

// metadataFields are the custom fields create-metadata answers, wherever its answer holds them: each
// object naming a customfield_ by fieldId, key or id, with a name, and the values it allows by their
// IDs, their value or name.
func metadataFields(raw []byte) map[string]jiraField {
	out := map[string]jiraField{}
	var walk func(v any)
	walk = func(v any) {
		switch v := v.(type) {
		case []any:
			for _, x := range v {
				walk(x)
			}
		case map[string]any:
			id := ""
			for _, k := range []string{"fieldId", "key", "id"} {
				if s, ok := v[k].(string); ok && jiraFieldRe.MatchString(s) {
					id = s
					break
				}
			}
			if name, ok := v["name"].(string); ok && id != "" && strings.TrimSpace(name) != "" {
				f := jiraField{Name: strings.TrimSpace(name)}
				if allowed, ok := v["allowedValues"].([]any); ok {
					for _, a := range allowed {
						if a, ok := a.(map[string]any); ok {
							vid, _ := a["id"].(string)
							value, _ := a["value"].(string)
							named, _ := a["name"].(string)
							if vid != "" && cmp.Or(value, named) != "" {
								if f.Values == nil {
									f.Values = map[string]string{}
								}
								f.Values[vid] = cmp.Or(value, named)
							}
						}
					}
				}
				out[id] = f
			}
			for _, x := range v {
				walk(x)
			}
		}
	}
	var v any
	if json.Unmarshal(raw, &v) == nil {
		walk(v)
	}
	return out
}
