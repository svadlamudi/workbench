package askspace

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"path/filepath"
	"slices"

	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/writes"
)

const maxAskspaceCleanups = 100 // spaces one request of POST /api/askspaces/cleanup names

// askspaceCleanupRequest is what POST /api/askspaces/cleanup takes: the spaces' paths, in order, those
// of them to remove with Force (uncommitted changes, commits no branch holds and other files of the
// folder too), and whether it is a preview.
type askspaceCleanupRequest struct {
	Paths  []string `json:"paths"`
	Force  []string `json:"force"`
	DryRun bool     `json:"dryRun"`
}

// askspaceCleanupLine is the answer's line for a space: whether it was (or would be) cleaned up, or
// why not; the terminals that go (a preview's) or went; the worktrees that go; and what else the
// workspace left, as a preview lists it or an outcome tells what became of it.
type askspaceCleanupLine struct {
	Path       string                 `json:"path"`
	OK         bool                   `json:"ok"`
	Reason     string                 `json:"reason,omitempty"`
	Forceable  bool                   `json:"forceable,omitempty"`
	AtWork     bool                   `json:"atWork,omitempty"` // a terminal of the space is at work: Force does not end it
	Sessions   []string               `json:"sessions"`
	Killed     []string               `json:"killed"`
	Trees      []string               `json:"trees"`
	Belongings []tickettool.Belonging `json:"belongings"`
}

func (a *Askspaces) handleCleanup(w http.ResponseWriter, r *http.Request) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		askspaceFail(w, http.StatusUnsupportedMediaType, errors.New("send {paths, dryRun} as JSON"))
		return
	}
	var in askspaceCleanupRequest
	dec := json.NewDecoder(io.LimitReader(r.Body, httpx.MaxAskspaceBody))
	dec.DisallowUnknownFields() // a field misspelt, dry_run say, would make a preview a run
	if err := dec.Decode(&in); err != nil {
		askspaceFail(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
		return
	}
	var paths []string
	for _, p := range in.Paths {
		if !slices.Contains(paths, p) {
			paths = append(paths, p)
		}
	}
	switch {
	case len(paths) == 0:
		askspaceFail(w, http.StatusBadRequest, errors.New("name the spaces to clean up in paths"))
		return
	case len(paths) > maxAskspaceCleanups:
		askspaceFail(w, http.StatusBadRequest, fmt.Errorf("%d spaces, at most %d at once", len(paths), maxAskspaceCleanups))
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	rc, enc := http.NewResponseController(w), json.NewEncoder(w)
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop a cleanup halfway
	for _, p := range paths {
		_ = enc.Encode(a.cleanupSpace(ctx, p, slices.Contains(in.Force, p), in.DryRun))
		_ = rc.Flush()
	}
}

// cleanupSpace previews, or with dryRun false runs, the cleanup of the review or PR space at path,
// forced when asked, holding it as /remove does, so that nothing makes, refreshes or removes it
// meanwhile.
func (a *Askspaces) cleanupSpace(ctx context.Context, path string, force, dryRun bool) askspaceCleanupLine {
	line := askspaceCleanupLine{Path: path, Sessions: []string{}, Killed: []string{}, Trees: []string{}, Belongings: []tickettool.Belonging{}}
	root := filepath.Clean(path)
	mark, ok := spaces.AskspaceRoot(a.S.Cfg.EffectiveSpacesDir(), root)
	switch {
	case !filepath.IsAbs(path) || !ok:
		line.Reason = fsx.TildePath(path) + " is no ask space"
		return line
	case mark.Kind != spaces.AskspaceKindPR && mark.Kind != spaces.AskspaceKindReview:
		line.Reason = filepath.Base(root) + " is no review or PR space"
		return line
	}
	if spaceEnderOf(a.S) == nil {
		line.Reason = "the ticket routes are off, so its terminals cannot be told"
		return line
	}
	name := filepath.Base(root)
	if !a.Claim(name) {
		line.Reason = name + " is being made, refreshed or removed"
		return line
	}
	defer a.Release(name)
	pre := a.preflight(ctx, name, root)
	o, names, e := pre.ender, pre.names, pre.end
	if pre.refused != "" {
		line.Reason = pre.refused
		return line
	}
	line.Sessions = slices.Clone(names)
	if pre.atWork != "" {
		line.Reason, line.AtWork = pre.atWork, true
		return line
	}
	held, others := a.holdings(ctx, root)
	for _, h := range held {
		line.Trees = append(line.Trees, filepath.Base(h.dir))
	}
	if b := askspaceBlocksOf(held, others); b.any() && !force {
		line.Reason, line.Forceable = b.text(), true
		return line
	}
	if dryRun {
		line.OK, line.Belongings = true, e.Preview(true)
		return line
	}
	res := tickettool.CleanResult{Steps: []writes.CLIStep{}, Killed: []string{}}
	if !o.KillNamed(names, &res) {
		line.Killed = res.Killed
		line.Reason = "cannot kill its terminals: " + textx.BlockedText(res.Steps[len(res.Steps)-1].Output)
		return line
	}
	line.Killed = res.Killed
	if err := a.removeSpace(ctx, root, mark, held, force); err != nil {
		line.Reason = o.Tilde(err.Error())
		slog.Warn("cannot clean up a review space", "space", name, "error", err)
		return line
	}
	e.End(ctx, &res)
	line.OK = true
	if res.Ended != nil {
		line.Belongings = res.Ended
	}
	slog.Info("cleaned up a review space", "space", name, "killed", res.Killed, "forced", force)
	return line
}

// spacePreflight is what every clean-up of a space checks before it removes anything: the terminals
// that go with it by name, why it cannot be told or must be left alone (refused: a terminal also
// working elsewhere), and what of it is at work (atWork, naming the terminal), which only the
// dialog's Force ends. Without the ticket routes it is empty: there are no terminals to tell.
type spacePreflight struct {
	ender           spaceEnder
	names           []string
	end             SpaceEnd
	refused, atWork string
	waiting         bool // all that is at work only waits for the user: the dialog ends it without Force
}

func (a *Askspaces) preflight(ctx context.Context, name, root string) spacePreflight {
	o := spaceEnderOf(a.S)
	if o == nil {
		return spacePreflight{}
	}
	names, refused := o.SpaceTerminals(root)
	if refused != "" {
		return spacePreflight{ender: o, refused: refused}
	}
	end := o.SpaceEnd(ctx, name, root, names)
	return spacePreflight{ender: o, names: names, end: end, atWork: end.WhyAtWork(), waiting: end.Waiting()}
}

// spaceEnder is what a space's cleanup asks of the ticket routes: the terminals of a space and what
// else of it lives on, and ending them as the Board's Clean up ends a ticket's.
type spaceEnder interface {
	SpaceTerminals(root string) ([]string, string)
	SpaceEnd(ctx context.Context, key, space string, names []string) SpaceEnd
	KillNamed(names []string, res *tickettool.CleanResult) bool
	Tilde(s string) string
}

// SpaceEnd is what lives on of a space beyond its terminals.
type SpaceEnd interface {
	WhyAtWork() string                        // why the cleanup leaves the space alone; "" when nothing of it is at work
	Waiting() bool                            // all that is at work is agents waiting for the user
	Preview(live bool) []tickettool.Belonging // what ending it ends
	End(ctx context.Context, res *tickettool.CleanResult)
}

// spaceEnderOf is the server's ticket routes as a space's cleanup uses them, nil without them.
func spaceEnderOf(s *serverpkg.Server) spaceEnder {
	if o, ok := tickettool.TicketsBySrv.Load(s); ok {
		if e, ok := o.(spaceEnder); ok {
			return e
		}
	}
	return nil
}
