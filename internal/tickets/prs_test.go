//go:build darwin || linux

package tickets

import (
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// standInGraphQL plays gh api graphql: it logs each call's arguments to a file of its own, and
// prints a fixture by the PR's number.
const standInGraphQL = `#!/bin/sh
{ printf '%s\n' "$@"; echo ----; } > @LOGS@/$$.log
n=
for a in "$@"; do case "$a" in number=*) n=${a#number=} ;; esac; done
case "$n" in
12) cat @FIXTURES@/open.json ;;
3) cat @FIXTURES@/draft.json; echo 'gh: Your token has not been granted the required scopes to execute this query.' >&2; exit 1 ;;
4) echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4 ;;
5) cat @FIXTURES@/notfound.json; echo 'gh: Could not resolve to a PullRequest with the number of 5.' >&2; exit 1 ;;
*) echo 'error connecting to api.github.com' >&2; exit 1 ;;
esac
`

// The queries run gh through the login shell, the values as arguments.
func TestPRsThroughTheLoginShell(t *testing.T) {
	t.Parallel()
	root := testkit.RealTempDir(t)
	bin, logs := filepath.Join(root, "bin"), filepath.Join(root, "logs")
	if err := os.MkdirAll(logs, 0o755); err != nil {
		t.Fatal(err)
	}
	fixtures, err := filepath.Abs(filepath.Join("testdata", "prs"))
	if err != nil {
		t.Fatal(err)
	}
	textx.WriteScript(t, filepath.Join(bin, "gh"), standInGraphQL, "@LOGS@", logs, "@FIXTURES@", fixtures)
	s := server.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TmuxSocket: "cbt-names-" + textx.RandomHex(6), TicketsDir: filepath.Join(root, "tickets")})
	mux := http.NewServeMux()
	s.Routes(mux, http.NotFoundHandler())
	o := ticketExtrasOf(s).(*TicketOps)
	o.Login = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	o.Env = []string{"PATH=" + bin + ":/usr/bin:/bin", "HOME=" + root}

	loggedOut, notFound := "https://github.com/example/web/pull/4", "https://github.com/example/web/pull/5"
	rec := testkit.Call(t, mux, "GET", testkit.PRQueryOf(testkit.PROpen, testkit.PRDraftGHE, loggedOut, notFound), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	rows := testkit.Decode[[]github.PRStatus](t, rec)
	if len(rows) != 4 || rows[0].Checks != "red" || !rows[1].Draft || rows[1].Error != "" {
		t.Fatalf("rows %+v", rows)
	}
	if rows[2].Error != "gh is not logged in to github.com, or its token expired: run gh auth login" || rows[3].Error != "Could not resolve to a PullRequest with the number of 5." {
		t.Errorf("errors %q, %q", rows[2].Error, rows[3].Error)
	}
	ents, err := os.ReadDir(logs)
	if err != nil || len(ents) != 4 {
		t.Fatalf("%d gh calls, %v", len(ents), err)
	}
	var ghe []string
	for _, ent := range ents {
		calls := testkit.Invocations(t, filepath.Join(logs, ent.Name()))
		if len(calls) != 1 || !slices.Equal(calls[0][:2], []string{"api", "graphql"}) || !slices.Contains(calls[0], "-F") {
			t.Errorf("gh called with %q", calls)
		}
		if slices.Contains(calls[0], "--hostname") {
			ghe = calls[0]
		}
	}
	if i := slices.Index(ghe, "--hostname"); i < 0 || ghe[i+1] != "ghe.example.com" || !slices.Contains(ghe, "owner=team") || !slices.Contains(ghe, "number=3") {
		t.Errorf("the GHE call: %q", ghe)
	}
}
