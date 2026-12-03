package main

// POST /api/askspaces/cleanup is the review board's Clean up: the review and PR spaces whose pull
// requests are all approved by you or merged (the page picks them: web/reviewboardutil.js
// cleanupCandidates), cleaned up after one confirmation as the Board's Clean up cleans a finished
// ticket up. Each space's idle terminals are killed, its worktrees and folder go as POST
// /api/askspaces/remove removes them, forced only for the spaces named in force, and what else the
// workspace left ends with it (ticketend.go: its Agent tab conversations, its review, set aside
// first, its editor drafts, its walkthrough files, the board's marks of its terminals). A space with a terminal or a job at work, a
// terminal that also works outside it, or a worktree that would lose something is left as it is,
// saying why, and forceable when only the worktrees or the folder hold it back, which Force would
// remove. {paths, dryRun: true} previews; the answer is a line of JSON per space, in order, each
// written as it lands (application/x-ndjson).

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
	Path       string      `json:"path"`
	OK         bool        `json:"ok"`
	Reason     string      `json:"reason,omitempty"`
	Forceable  bool        `json:"forceable,omitempty"`
	Sessions   []string    `json:"sessions"`
	Killed     []string    `json:"killed"`
	Trees      []string    `json:"trees"`
	Belongings []belonging `json:"belongings"`
}

func (a *askspaces) handleCleanup(w http.ResponseWriter, r *http.Request) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		askspaceFail(w, http.StatusUnsupportedMediaType, errors.New("send {paths, dryRun} as JSON"))
		return
	}
	var in askspaceCleanupRequest
	dec := json.NewDecoder(io.LimitReader(r.Body, maxAskspaceBody))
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
func (a *askspaces) cleanupSpace(ctx context.Context, path string, force, dryRun bool) askspaceCleanupLine {
	line := askspaceCleanupLine{Path: path, Sessions: []string{}, Killed: []string{}, Trees: []string{}, Belongings: []belonging{}}
	root := filepath.Clean(path)
	mark, ok := askspaceRoot(a.s.cfg.spacesDir(), root)
	switch {
	case !filepath.IsAbs(path) || !ok:
		line.Reason = tildePath(path) + " is no ask space"
		return line
	case mark.Kind != askspaceKindPR && mark.Kind != askspaceKindReview:
		line.Reason = filepath.Base(root) + " is no review or PR space"
		return line
	}
	o := spaceEnderOf(a.s)
	if o == nil {
		line.Reason = "the ticket routes are off, so its terminals cannot be told"
		return line
	}
	name := filepath.Base(root)
	if !a.claim(name) {
		line.Reason = name + " is being made, refreshed or removed"
		return line
	}
	defer a.release(name)
	names, reason := o.spaceTerminals(root)
	if reason != "" {
		line.Reason = reason
		return line
	}
	e := o.spaceEnd(ctx, name, root, names)
	line.Sessions = slices.Clone(names)
	if reason := e.whyAtWork(); reason != "" {
		line.Reason = reason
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
		line.OK, line.Belongings = true, e.preview(true)
		return line
	}
	res := cleanResult{Steps: []cliStep{}, Killed: []string{}}
	if !o.killNamed(names, &res) {
		line.Killed = res.Killed
		line.Reason = "cannot kill its terminals: " + blockedText(res.Steps[len(res.Steps)-1].Output)
		return line
	}
	line.Killed = res.Killed
	if err := a.removeSpace(ctx, root, mark, held, force); err != nil {
		line.Reason = o.tilde(err.Error())
		slog.Warn("cannot clean up a review space", "space", name, "error", err)
		return line
	}
	e.end(ctx, &res)
	line.OK = true
	if res.Ended != nil {
		line.Belongings = res.Ended
	}
	slog.Info("cleaned up a review space", "space", name, "killed", res.Killed, "forced", force)
	return line
}

// spaceEnder is what a space's cleanup asks of the ticket routes: the terminals of a space and what
// else of it lives on, and ending them as the Board's Clean up ends a ticket's.
type spaceEnder interface {
	spaceTerminals(root string) ([]string, string)
	spaceEnd(ctx context.Context, key, space string, names []string) spaceEnd
	killNamed(names []string, res *cleanResult) bool
	tilde(s string) string
}

// spaceEnd is what lives on of a space beyond its terminals.
type spaceEnd interface {
	whyAtWork() string             // why the cleanup leaves the space alone; "" when nothing of it is at work
	preview(live bool) []belonging // what ending it ends
	end(ctx context.Context, res *cleanResult)
}

// spaceEnderOf is the server's ticket routes as a space's cleanup uses them, nil without them.
func spaceEnderOf(s *server) spaceEnder {
	if o, ok := ticketsBySrv.Load(s); ok {
		if e, ok := o.(spaceEnder); ok {
			return e
		}
	}
	return nil
}
