//go:build darwin || linux

package main

// prready.go: the PRs tab's Ready for review, POST /api/prs/ready {ws, repo, number}, registered with
// the PR routes beside GET /api/prs/workspace. It marks a draft the workspace's PRs tab lists ready
// for review on GitHub as the agent's gh_pr_ready card does, through the same code (markReady: a repo
// Workbench knows, gh pr ready with exec arguments and no prompt, what Workbench keeps of the PR
// forgotten and the inbox read again), for no card: the tab's own guard stands in for a card's
// apply-once rule (agentapply.go), which stays as it is. Before gh runs it refuses (400 {error}) what
// is no JSON object of those fields alone, a workspace that is no absolute path, a repo or a number
// the card's route refuses too (ghPRRequest.check), a repo Workbench does not know (checkRepo), a PR
// the workspace's tab does not list (workspacePRsOf), and one GitHub has as no open draft, by its row
// as GET /api/prs reads it (kept, else read now): merged, closed (a closed draft too, which GitHub
// keeps a draft) or ready for review already; a row that cannot be read marks nothing (502 {error},
// saying why). A PR is marked once at a time, another request meanwhile refused (409), so that a
// double click marks it once: one after it finds its row forgotten and read again, no draft. It
// answers as the card's route does, {url, repo, number, already?, ticket?}, gh failing 502 {error}
// in gh's words. While GitHub is off it answers 503 {error} (errGitHubOff), reading nothing.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"slices"
	"strings"
)

// prReadyRequest is what Ready for review sends: the workspace whose PRs tab asks, and the pull
// request, named as a card names it.
type prReadyRequest struct {
	WS string `json:"ws"`
	ghPRRequest
}

func (p *prOps) handleReady(w http.ResponseWriter, r *http.Request) {
	done := p.readyFromTab(r)
	if done.code >= http.StatusInternalServerError {
		slog.Warn("Ready for review failed", "error", done.text)
	}
	writeJSONCode(w, done.code, done.answer)
}

// readyFromTab checks a Ready for review and marks its pull request ready (markReady), once at a
// time; a page that leaves meanwhile does not stop it halfway.
func (p *prOps) readyFromTab(r *http.Request) writeDone {
	if !p.o.s.cfg.githubOn() {
		return writeFail(http.StatusServiceUnavailable, "", errGitHubOff)
	}
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return writeFail(http.StatusBadRequest, "", errors.New("send the request as a JSON object"))
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxWriteBody+1))
	switch {
	case err != nil:
		return writeFail(http.StatusBadRequest, "", fmt.Errorf("cannot read the request: %w", err))
	case len(body) > maxWriteBody:
		return writeFail(http.StatusBadRequest, "", fmt.Errorf("the request is larger than %d bytes", maxWriteBody))
	}
	req, err := decodeWrite[prReadyRequest](body, "gh_pr_ready")
	var ws string
	var pr ghTarget
	if err == nil {
		ws, err = prWorkspacePath(req.WS)
	}
	if err == nil {
		pr, err = req.check()
	}
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	ctx := context.WithoutCancel(r.Context())
	if failed := p.checkRepo(ctx, pr.repo); failed != nil {
		return *failed
	}
	listed := p.workspacePRsOf(ws).PRs
	i := slices.IndexFunc(listed, func(u string) bool { return strings.EqualFold(u, pr.url()) })
	if i < 0 {
		return writeFail(http.StatusBadRequest, "", fmt.Errorf("%s is not one of this workspace's pull requests", pr.name()))
	}
	release, ok := p.claimReady(pr.url())
	if !ok {
		return writeFail(http.StatusConflict, "", fmt.Errorf("%s is being marked ready for review already", pr.name()))
	}
	defer release()
	switch row := p.get(ctx, listed[i], false); {
	case row.Error != "":
		return writeFail(http.StatusBadGateway, "", fmt.Errorf("%s could not be read from GitHub: %s", pr.name(), row.Error))
	case row.State != "OPEN":
		return writeFail(http.StatusBadRequest, "", fmt.Errorf("%s is %s: only an open draft can be marked ready for review", pr.name(), strings.ToLower(row.State)))
	case !row.Draft:
		return writeFail(http.StatusBadRequest, "", fmt.Errorf("%s is not a draft: it is ready for review already", pr.name()))
	}
	return p.markReady(ctx, pr)
}

// claimReady marks a pull request as being made ready for review by the PRs tab, its address in any
// case; false while it is already. release ends that.
func (p *prOps) claimReady(prURL string) (release func(), ok bool) {
	key := strings.ToLower(prURL)
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.readying[key] {
		return nil, false
	}
	p.readying[key] = true
	return func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		delete(p.readying, key)
	}, true
}
