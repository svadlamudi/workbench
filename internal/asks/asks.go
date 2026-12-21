// Package asks is the ask model: what Workbench asks of the user (a question, a decision, a gate, a
// hand-off, drafts to judge, a sign-in, a turn on the dev env…), one shape for the server and the
// client (web/asks.js). Sources in this package's files add asks; GET /api/asks lists them all,
// oldest first.
package asks

import (
	"net/http"
	"sort"

	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// Option is one answer an ask offers.
type Option struct {
	Label       string `json:"label"`
	Detail      string `json:"detail,omitempty"`
	Recommended bool   `json:"recommended,omitempty"`
}

// Question is one of the decisions an ask of several holds.
type Question struct {
	ID      string   `json:"id"`
	Text    string   `json:"text"`
	Options []Option `json:"options,omitempty"`
	Answer  string   `json:"answer,omitempty"`
}

// Ask is one thing Workbench asks of the user. Workspace is the workspace's path, "" for none; Since
// is when it was asked (RFC 3339); State is open, answered or obsolete; Session is the tmux session
// an answer goes to, and Delivery how (picker, message or paste).
type Ask struct {
	ID          string     `json:"id"`
	Workspace   string     `json:"workspace"`
	Key         string     `json:"key,omitempty"`
	Kind        string     `json:"kind"`
	Title       string     `json:"title"`
	Detail      string     `json:"detail,omitempty"`
	AskedBy     string     `json:"askedBy,omitempty"`
	Since       string     `json:"since,omitempty"`
	Ref         string     `json:"ref,omitempty"`
	Context     string     `json:"context,omitempty"`
	Options     []Option   `json:"options,omitempty"`
	Questions   []Question `json:"questions,omitempty"`
	Explainer   string     `json:"explainer,omitempty"`
	State       string     `json:"state"`
	ObsoleteWhy string     `json:"obsoleteWhy,omitempty"`
	Session     string     `json:"session,omitempty"`
	Delivery    string     `json:"delivery,omitempty"`
}

// Source lists the asks one part of Workbench has for the user.
type Source func(*serverpkg.Server) []Ask

// Sources are every source of asks; each file of this package that adds one appends it from init.
var Sources []Source

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerAsks) }

func registerAsks(s *serverpkg.Server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/asks", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteJSON(w, map[string][]Ask{"asks": All(s)})
	})
}

// All is every source's asks, oldest first; an ask without a time goes last.
func All(s *serverpkg.Server) []Ask {
	out := []Ask{}
	for _, src := range Sources {
		out = append(out, src(s)...)
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i].Since, out[j].Since
		if (a == "") != (b == "") {
			return b == ""
		}
		return a < b
	})
	return out
}
