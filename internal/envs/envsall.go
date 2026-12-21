package envs

import (
	"cmp"
	"encoding/json"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/svadlamudi/workbench/internal/httpx"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
)

// GET /api/envs/all: the Environments tab's one table. Every workspace's envs, as each one's Store
// file keeps them (ticket spaces' docs folders and the config dir's envs folder), and every ticket's
// own sandbox as the ledger records it, beside the space the ticket works in. The page lays the
// ledger's sandbox under a set env of the same name, as the Env pane does (envutil.merge). Logins stay
// per env through GET /api/envs/creds.

type WorkspaceEnvs struct {
	Workspace string `json:"workspace"`
	Key       string `json:"key,omitempty"`
	Envs      []Env  `json:"envs"`
}

type LedgerSandbox struct {
	Key       string          `json:"key"`
	Title     string          `json:"title,omitempty"`
	Workspace string          `json:"workspace,omitempty"`
	Sandbox   SandboxOfTicket `json:"sandbox"`
}

type SandboxOfTicket struct {
	ID       string          `json:"id"`
	State    string          `json:"state"`
	Expires  string          `json:"expires"`
	URL      string          `json:"url,omitempty"`
	Label    string          `json:"label,omitempty"`
	Deployed []SandboxDeploy `json:"deployed"`
}

type SandboxDeploy struct {
	App    string `json:"app"`
	Commit string `json:"commit"`
	At     string `json:"at"`
}

type AllEnvs struct {
	Workspaces []WorkspaceEnvs `json:"workspaces"`
	Sandboxes  []LedgerSandbox `json:"sandboxes"`
}

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerAll)
}

func registerAll(s *serverpkg.Server, mux *http.ServeMux) {
	st := &Store{S: s}
	mux.HandleFunc("GET /api/envs/all", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteJSON(w, st.All())
	})
}

// All reads every workspace's envs and the ledger's sandboxes, workspaces by path.
func (st *Store) All() AllEnvs {
	st.mu.Lock()
	defer st.mu.Unlock()
	out := AllEnvs{Workspaces: []WorkspaceEnvs{}, Sandboxes: []LedgerSandbox{}}
	seen := map[string]bool{}
	add := func(ws string) {
		if ws == "" || seen[ws] {
			return
		}
		seen[ws] = true
		v, err := st.read(ws)
		if err == nil && len(v.Envs) > 0 {
			out.Workspaces = append(out.Workspaces, WorkspaceEnvs{Workspace: v.Workspace, Key: v.Key, Envs: v.Envs})
		}
	}
	for _, ws := range st.ticketSpaces() {
		add(ws)
	}
	for _, ws := range st.configDirWorkspaces() {
		add(ws)
	}
	slices.SortFunc(out.Workspaces, func(a, b WorkspaceEnvs) int { return cmp.Compare(a.Workspace, b.Workspace) })
	out.Sandboxes = st.ledgerSandboxes()
	return out
}

func (st *Store) ticketSpaces() []string {
	dir := st.S.Cfg.EffectiveSpacesDir()
	ents, _ := os.ReadDir(dir)
	var out []string
	for _, e := range ents {
		if e.IsDir() && spaces.TicketSpace(st.S.Cfg, e.Name()) != "" {
			out = append(out, filepath.Join(filepath.Clean(dir), e.Name()))
		}
	}
	return out
}

// configDirWorkspaces are the workspaces whose files sit in the config dir, as each file names its own.
func (st *Store) configDirWorkspaces() []string {
	dir := filepath.Join(configDir(st.S.Cfg), configDirOf)
	ents, _ := os.ReadDir(dir)
	var out []string
	for _, e := range ents {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil || len(data) > maxFileSize {
			continue
		}
		var f envsFileData
		if json.Unmarshal(data, &f) == nil && filepath.IsAbs(f.Workspace) {
			out = append(out, filepath.Clean(f.Workspace))
		}
	}
	return out
}

func (st *Store) ledgerSandboxes() []LedgerSandbox {
	dir := st.S.Cfg.EffectiveTicketsDir()
	if dir == "" {
		return []LedgerSandbox{}
	}
	var l ledgerpkg.Ledger
	out := []LedgerSandbox{}
	for _, t := range l.Read(dir) {
		s := t.Sandbox
		if s == nil || s.ID == "" {
			continue
		}
		sb := SandboxOfTicket{ID: s.ID, State: s.State, Expires: s.Expires, Label: s.Label, Deployed: []SandboxDeploy{}}
		if u, err := url.Parse(s.ConsoleURL); err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" {
			sb.URL = s.ConsoleURL
		}
		for _, app := range slices.Sorted(maps.Keys(s.Deployed)) {
			sb.Deployed = append(sb.Deployed, SandboxDeploy{App: app, Commit: s.Deployed[app].Commit, At: s.Deployed[app].At})
		}
		out = append(out, LedgerSandbox{Key: t.Key, Title: t.Title, Workspace: spaces.TicketSpace(st.S.Cfg, t.Key), Sandbox: sb})
	}
	return out
}
