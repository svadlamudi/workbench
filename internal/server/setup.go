package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/writes"
)

// SetupFolder is a folder first launch shows: where it is, how many repos it holds (clones), and
// whether the ticket plugin owns it (then Workbench only shows it).
type SetupFolder struct {
	Path   string `json:"path"`
	Repos  int    `json:"repos,omitempty"`
	Plugin bool   `json:"plugin,omitempty"`
}

// SetupJira is the Jira first launch knows of: the REST site and email Connect Jira… wrote.
type SetupJira struct {
	Connected bool   `json:"connected"`
	Site      string `json:"site,omitempty"`
	Email     string `json:"email,omitempty"`
}

// SetupState is GET /api/setup's answer.
type SetupState struct {
	Done           bool                     `json:"done"`
	Probe          SetupProbe               `json:"probe"`
	Clones         SetupFolder              `json:"clones"`
	Spaces         SetupFolder              `json:"spaces"`
	DevEnv         string                   `json:"devEnv,omitempty"`
	QAEnvs         []string                 `json:"qaEnvs"`
	Jira           SetupJira                `json:"jira"`
	TicketPlugin   bool                     `json:"ticketPlugin"`
	TicketDefaults configpkg.TicketDefaults `json:"ticketDefaults"`
	MaxPasses      int                      `json:"maxPasses"`
	UI             map[string]any           `json:"ui,omitempty"`
	Sample         string                   `json:"sample,omitempty"`
}

// setupEnv is the environment the setup probe runs in; tests stand in their own.
var setupEnv = func(c *configpkg.Config) []string { return c.CLIEnvironment(os.Getenv) }

// jiraSiteURL is the base URL of a Jira site's REST API; tests point it at an httptest server.
var jiraSiteURL = func(site string) string { return "https://" + site }

// storeJiraToken keeps a Jira API token as the password of the Keychain item service/email.
var storeJiraToken = func(ctx context.Context, service, email, token string) error {
	out, err := exec.CommandContext(ctx, "/usr/bin/security", "add-generic-password", "-U", "-s", service, "-a", email, "-w", token).CombinedOutput()
	if err != nil {
		return fmt.Errorf("could not keep the token in the Keychain: %s", strings.TrimSpace(string(out)))
	}
	return nil
}

// JiraKeychainService is the Keychain item Connect Jira… keeps the API token in.
const JiraKeychainService = "workbench-jira"

const (
	sampleKey       = "PROJ-12"
	sampleDir       = "PROJ-12-sample"
	setupProbeWait  = 10 * time.Second
	jiraCheckWait   = 15 * time.Second
	maxSetupRequest = 64 << 10
)

func countRepos(dir string) int {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	n := 0
	for _, e := range entries {
		if _, err := os.Stat(filepath.Join(dir, e.Name(), ".git")); err == nil {
			n++
		}
	}
	return n
}

// SampleRoot is the sample workspace's folder, "" while there is none.
func (s *Server) SampleRoot() string {
	root := filepath.Join(s.Cfg.EffectiveSpacesDir(), sampleDir)
	if writes.IsSample(root) {
		return root
	}
	return ""
}

// SampleNames are what names the sample workspace in a write's request (writes.SampleGuard): its
// root and its key, none while there is no sample.
func (s *Server) SampleNames() []string {
	if root := s.SampleRoot(); root != "" {
		return []string{root, sampleKey}
	}
	return nil
}

// Setup is GET /api/setup's answer: whether first launch is done, and what it found; with probe
// false it looks for no tools, so a boot that only asks whether to show first launch stays quick.
func (s *Server) Setup(probe bool) SetupState {
	c := s.Cfg
	st := SetupState{
		Done:           c.IsSetupDone(c.EffectiveTicketsDir()),
		TicketPlugin:   c.TicketCLISource() == configpkg.SourcePlugin,
		TicketDefaults: c.TicketDefaults,
		MaxPasses:      c.TicketDefaults.Passes(),
		UI:             c.UI,
		QAEnvs:         []string{"sandbox"},
		Sample:         s.SampleRoot(),
	}
	clones := c.EffectiveClonesDir()
	st.Clones = SetupFolder{Path: clones, Repos: countRepos(clones), Plugin: strings.HasPrefix(c.SettingSource("clones_dir"), configpkg.SourcePlugin)}
	st.Spaces = SetupFolder{Path: c.EffectiveSpacesDir(), Plugin: strings.HasPrefix(c.SettingSource("spaces_dir"), configpkg.SourcePlugin)}
	if e := c.EffectiveDevEnv(); e != nil {
		st.DevEnv = e.Name
		st.QAEnvs = append(st.QAEnvs, e.Name)
	}
	if j := c.EffectiveJiraREST(); j != nil {
		st.Jira = SetupJira{Connected: true, Site: j.Site, Email: j.Email}
	}
	if probe {
		st.Probe = ProbeSetup(c, setupEnv(c), setupProbeWait)
	}
	return st
}

func decodeSetup(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxSetupRequest))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
		return false
	}
	return true
}

// setupFinish is POST /api/setup/finish's body: the wizard's picks, both optional.
type setupFinish struct {
	TicketDefaults *configpkg.TicketDefaults `json:"ticket_defaults"`
	UI             map[string]any            `json:"ui"`
}

// FinishSetup writes setup_done with the wizard's ticket defaults and ui seed, every other key of
// config.json kept, and sets them on the running config.
func (s *Server) FinishSetup(f setupFinish) error {
	kv := map[string]any{"setup_done": true}
	if f.TicketDefaults != nil {
		if err := f.TicketDefaults.Check(); err != nil {
			return err
		}
		kv["ticket_defaults"] = f.TicketDefaults
	}
	if f.UI != nil {
		kv["ui"] = f.UI
	}
	s.Mu.Lock()
	defer s.Mu.Unlock()
	if err := s.Cfg.WriteKeys(kv); err != nil {
		return err
	}
	s.Cfg.SetupDone = true
	if f.TicketDefaults != nil {
		s.Cfg.TicketDefaults = *f.TicketDefaults
	}
	if f.UI != nil {
		s.Cfg.UI = f.UI
	}
	return nil
}

var jiraSiteRe = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$`)

// setupJira is POST /api/setup/jira's body.
type setupJira struct {
	Site  string `json:"site"`
	Email string `json:"email"`
	Token string `json:"token"`
}

// jiraMyself asks the site who the token signs in as (GET /rest/api/3/myself) and answers the
// account's display name; the token goes to the site alone and is never put in an error.
func jiraMyself(ctx context.Context, j setupJira) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, jiraSiteURL(j.Site)+"/rest/api/3/myself", nil)
	if err != nil {
		return "", err
	}
	req.SetBasicAuth(j.Email, j.Token)
	req.Header.Set("Accept", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("could not reach %s", j.Site)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return "", errors.New("Jira refused the email and token: check both, and that the token is an API token (id.atlassian.com › Security)")
	case resp.StatusCode != http.StatusOK:
		return "", fmt.Errorf("Jira answered %d", resp.StatusCode)
	}
	var me struct {
		DisplayName string `json:"displayName"`
	}
	if err := json.Unmarshal(body, &me); err != nil {
		return "", errors.New("the site's answer is not Jira's")
	}
	return me.DisplayName, nil
}

// ConnectJira checks the site, email and token against Jira, keeps the token in the Keychain and
// writes jira_rest, answering who the token signs in as.
func (s *Server) ConnectJira(ctx context.Context, j setupJira) (string, error) {
	j.Site = strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(j.Site), "https://"), "/")
	j.Email = strings.TrimSpace(j.Email)
	switch {
	case !jiraSiteRe.MatchString(j.Site) || len(j.Site) > 253:
		return "", fmt.Errorf("%q is not a site's host name, like example.atlassian.net", j.Site)
	case !strings.Contains(j.Email, "@") || len(j.Email) > 254 || strings.ContainsAny(j.Email, " \t\n"):
		return "", fmt.Errorf("%q is not an email address", j.Email)
	case strings.TrimSpace(j.Token) == "" || len(j.Token) > 1024:
		return "", errors.New("the API token is empty")
	}
	ctx, cancel := context.WithTimeout(ctx, jiraCheckWait)
	defer cancel()
	name, err := jiraMyself(ctx, j)
	if err != nil {
		return "", err
	}
	if err := storeJiraToken(ctx, JiraKeychainService, j.Email, j.Token); err != nil {
		return "", err
	}
	rest := &configpkg.JiraRESTConfig{Site: j.Site, Email: j.Email, Keychain: JiraKeychainService}
	s.Mu.Lock()
	defer s.Mu.Unlock()
	if err := s.Cfg.WriteKeys(map[string]any{"jira_rest": rest}); err != nil {
		return "", err
	}
	s.Cfg.JiraREST = rest
	return name, nil
}

// sampleFiles are the sample workspace's files beside its marker: the api and web repos' main
// branches, then what the ticket changed, and the ticket's docs.
var sampleFiles = map[string]map[string]string{
	"api": {
		"README.md":   "# api\n\nThe invoicing API of acme's sample app.\n",
		"invoices.go": "package api\n\n// Invoice is one invoice of a customer.\ntype Invoice struct {\n\tID       string\n\tCustomer string\n\tTotal    int64\n}\n",
	},
	"web": {
		"README.md":     "# web\n\nThe invoices page of acme's sample app.\n",
		"invoices.html": "<!doctype html>\n<title>Invoices</title>\n<table id=\"invoices\"></table>\n",
	},
}

var sampleChanges = map[string]map[string]string{
	"api": {"export.go": "package api\n\nimport \"strings\"\n\n// ExportCSV writes invoices as CSV rows: id, customer, total.\nfunc ExportCSV(invoices []Invoice) string {\n\tvar b strings.Builder\n\tb.WriteString(\"id,customer,total\\n\")\n\tfor _, inv := range invoices {\n\t\tb.WriteString(inv.ID + \",\" + inv.Customer + \",\" + itoa(inv.Total) + \"\\n\")\n\t}\n\treturn b.String()\n}\n\nfunc itoa(n int64) string {\n\tif n == 0 {\n\t\treturn \"0\"\n\t}\n\tvar d []byte\n\tfor ; n > 0; n /= 10 {\n\t\td = append([]byte{byte('0' + n%10)}, d...)\n\t}\n\treturn string(d)\n}\n"},
	"web": {"invoices.html": "<!doctype html>\n<title>Invoices</title>\n<button id=\"export\">Export CSV</button>\n<table id=\"invoices\"></table>\n"},
}

var sampleDocs = map[string]string{
	sampleKey + "-plan.md":    "# " + sampleKey + ": Export invoices as CSV\n\n## Decisions\n\n1. Columns: id, customer, total.\n2. The button sits above the table.\n\n## Steps\n\n- api: `ExportCSV`\n- web: the Export CSV button\n",
	sampleKey + "-handoff.md": "# Hand-off: " + sampleKey + "\n\nExport CSV is in. QA run 1 passed R-01 and R-02 on the sandbox.\n\nThis is the sample workspace: nothing here is pushed, posted or merged.\n",
}

func sampleGit(ctx context.Context, dir string, args ...string) error {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=alex", "GIT_AUTHOR_EMAIL=alex@example.com", "GIT_COMMITTER_NAME=alex", "GIT_COMMITTER_EMAIL=alex@example.com")
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("git %s: %s", strings.Join(args, " "), strings.TrimSpace(string(out)))
	}
	return nil
}

func writeFiles(dir string, files map[string]string) error {
	for name, text := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o644); err != nil {
			return err
		}
	}
	return nil
}

// BuildSample makes the sample workspace in the spaces folder, once: a ticket PROJ-12 of acme with
// the repos api and web, each a git repo with its main branch and the ticket's change on its own
// branch, and the ticket's plan and hand-off. Its marker makes every write for it refused
// (writes.SampleGuard). It answers the workspace's folder.
func (s *Server) BuildSample(ctx context.Context) (string, error) {
	if root := s.SampleRoot(); root != "" {
		return root, nil
	}
	root := filepath.Join(s.Cfg.EffectiveSpacesDir(), sampleDir)
	if _, err := os.Stat(root); err == nil {
		return "", fmt.Errorf("%s is there and is not the sample", root)
	}
	if err := os.MkdirAll(root, 0o755); err != nil {
		return "", err
	}
	built := false
	defer func() {
		if !built {
			os.RemoveAll(root)
		}
	}()
	for _, repo := range []string{"api", "web"} {
		dir := filepath.Join(root, repo)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return "", err
		}
		steps := []func() error{
			func() error { return sampleGit(ctx, dir, "init", "-q", "-b", "main") },
			func() error { return writeFiles(dir, sampleFiles[repo]) },
			func() error { return sampleGit(ctx, dir, "add", "-A") },
			func() error { return sampleGit(ctx, dir, "commit", "-q", "-m", "Invoices") },
			func() error { return sampleGit(ctx, dir, "checkout", "-q", "-b", "alex/"+sampleKey) },
			func() error { return writeFiles(dir, sampleChanges[repo]) },
			func() error { return sampleGit(ctx, dir, "add", "-A") },
			func() error { return sampleGit(ctx, dir, "commit", "-q", "-m", sampleKey+": Export invoices as CSV") },
		}
		for _, step := range steps {
			if err := step(); err != nil {
				return "", err
			}
		}
	}
	docs := filepath.Join(root, s.Cfg.EffectiveSpaceDocsFolder())
	if err := os.MkdirAll(docs, 0o755); err != nil {
		return "", err
	}
	if err := writeFiles(docs, sampleDocs); err != nil {
		return "", err
	}
	marker, _ := json.Marshal(map[string]string{"key": sampleKey, "created": time.Now().UTC().Format(time.RFC3339)})
	if err := os.WriteFile(filepath.Join(root, writes.SampleMarker), marker, 0o644); err != nil {
		return "", err
	}
	built = true
	return root, nil
}

func registerSetup(s *Server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/setup", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteJSON(w, s.Setup(r.URL.Query().Get("probe") != "0"))
	})
	mux.HandleFunc("POST /api/setup/finish", func(w http.ResponseWriter, r *http.Request) {
		var f setupFinish
		if !decodeSetup(w, r, &f) {
			return
		}
		if err := s.FinishSetup(f); err != nil {
			httpx.HTTPErr(w, http.StatusBadRequest, err)
			return
		}
		httpx.WriteJSON(w, map[string]bool{"done": true})
	})
	mux.HandleFunc("POST /api/setup/jira", func(w http.ResponseWriter, r *http.Request) {
		var j setupJira
		if !decodeSetup(w, r, &j) {
			return
		}
		name, err := s.ConnectJira(r.Context(), j)
		if err != nil {
			httpx.HTTPErr(w, http.StatusBadRequest, err)
			return
		}
		httpx.WriteJSON(w, map[string]string{"site": s.Cfg.JiraREST.Site, "name": name})
	})
	mux.HandleFunc("POST /api/setup/sample", func(w http.ResponseWriter, r *http.Request) {
		root, err := s.BuildSample(r.Context())
		if err != nil {
			httpx.HTTPErr(w, http.StatusInternalServerError, err)
			return
		}
		httpx.WriteJSON(w, map[string]string{"path": root, "key": sampleKey})
	})
}

func init() { RouteRegistrars = append(RouteRegistrars, registerSetup) }
