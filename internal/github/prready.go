//go:build darwin || linux

package github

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

	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/writes"
)

// prReadyRequest is what Ready for review sends: the workspace whose PRs tab asks, and the pull
// request, named as a card names it.
type prReadyRequest struct {
	WS string `json:"ws"`
	ghPRRequest
}

func (p *PROps) handleReady(w http.ResponseWriter, r *http.Request) {
	done := p.readyFromTab(r)
	if done.Code >= http.StatusInternalServerError {
		slog.Warn("Ready for review failed", "error", done.Text)
	}
	httpx.WriteJSONCode(w, done.Code, done.Answer)
}

// readyFromTab checks a Ready for review and marks its pull request ready (markReady), once at a
// time; a page that leaves meanwhile does not stop it halfway.
func (p *PROps) readyFromTab(r *http.Request) writes.WriteDone {
	if !p.o.S.Cfg.GithubOn() {
		return writes.WriteFail(http.StatusServiceUnavailable, "", ErrGitHubOff)
	}
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return writes.WriteFail(http.StatusBadRequest, "", errors.New("send the request as a JSON object"))
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, writes.MaxWriteBody+1))
	switch {
	case err != nil:
		return writes.WriteFail(http.StatusBadRequest, "", fmt.Errorf("cannot read the request: %w", err))
	case len(body) > writes.MaxWriteBody:
		return writes.WriteFail(http.StatusBadRequest, "", fmt.Errorf("the request is larger than %d bytes", writes.MaxWriteBody))
	}
	req, err := writes.DecodeWrite[prReadyRequest](body, "gh_pr_ready")
	var ws string
	var pr GHTarget
	if err == nil {
		ws, err = prWorkspacePath(req.WS)
	}
	if err == nil {
		pr, err = req.check()
	}
	if err != nil {
		return writes.WriteFail(http.StatusBadRequest, "", err)
	}
	ctx := context.WithoutCancel(r.Context())
	if failed := p.checkRepo(ctx, pr.Repo); failed != nil {
		return *failed
	}
	listed := p.workspacePRsOf(ws).PRs
	i := slices.IndexFunc(listed, func(u string) bool { return strings.EqualFold(u, pr.url()) })
	if i < 0 {
		return writes.WriteFail(http.StatusBadRequest, "", fmt.Errorf("%s is not one of this workspace's pull requests", pr.Name()))
	}
	release, ok := p.claimReady(pr.url())
	if !ok {
		return writes.WriteFail(http.StatusConflict, "", fmt.Errorf("%s is being marked ready for review already", pr.Name()))
	}
	defer release()
	switch row := p.Get(ctx, listed[i], false); {
	case row.Error != "":
		return writes.WriteFail(http.StatusBadGateway, "", fmt.Errorf("%s could not be read from GitHub: %s", pr.Name(), row.Error))
	case row.State != "OPEN":
		return writes.WriteFail(http.StatusBadRequest, "", fmt.Errorf("%s is %s: only an open draft can be marked ready for review", pr.Name(), strings.ToLower(row.State)))
	case !row.Draft:
		return writes.WriteFail(http.StatusBadRequest, "", fmt.Errorf("%s is not a draft: it is ready for review already", pr.Name()))
	}
	return p.markReady(ctx, pr)
}

// claimReady marks a pull request as being made ready for review by the PRs tab, its address in any
// case; false while it is already. release ends that.
func (p *PROps) claimReady(prURL string) (release func(), ok bool) {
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
