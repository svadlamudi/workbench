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
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/writes"
)

// POST /api/github/pr/merge {ws, repo, number, method}: the PRs pane's "Merge N in order" runner merges
// one pull request of a workspace at a time, only on the user's click. It goes through the same gate as
// the other GitHub writes (same-site request, GitHub on, a repo Workbench knows) and merges only an open,
// non-draft pull request the workspace lists: gh pr merge N -R OWNER/NAME --squash|--merge|--rebase.

var mergeFlags = map[string]string{"squash": "--squash", "merge": "--merge", "rebase": "--rebase"}

type prMergeRequest struct {
	WS     string `json:"ws"`
	Method string `json:"method"`
	ghPRRequest
}

type mergeAnswer struct {
	ghWritten
	Method string `json:"method"`
	Merged bool   `json:"merged"`
}

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerMerge)
}

// registerMerge looks the PR state up per request: the ticket routes that make it register after this
// package's init.
func registerMerge(s *serverpkg.Server, mux *http.ServeMux) {
	mux.HandleFunc("POST /api/github/pr/merge", func(w http.ResponseWriter, r *http.Request) {
		p := PROpsOf(s)
		if p == nil {
			httpx.HTTPErr(w, http.StatusServiceUnavailable, errors.New("pull requests are not available on this server"))
			return
		}
		p.o.Handle(p.handleMerge)(w, r)
	})
}

func (p *PROps) handleMerge(w http.ResponseWriter, r *http.Request) {
	done := p.mergeFromPane(r)
	if done.Code >= http.StatusInternalServerError {
		slog.Warn("merge failed", "error", done.Text)
	}
	httpx.WriteJSONCode(w, done.Code, done.Answer)
}

func (p *PROps) mergeFromPane(r *http.Request) writes.WriteDone {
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
	req, err := writes.DecodeWrite[prMergeRequest](body, "gh_pr_merge")
	var ws string
	var pr GHTarget
	if err == nil {
		ws, err = prWorkspacePath(req.WS)
	}
	if err == nil {
		pr, err = req.check()
	}
	method := req.Method
	if method == "" {
		method = "squash"
	}
	if err == nil && mergeFlags[method] == "" {
		err = fmt.Errorf("method %q is not squash, merge or rebase", req.Method)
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
	switch row := p.Get(ctx, listed[i], false); {
	case row.Error != "":
		return writes.WriteFail(http.StatusBadGateway, "", fmt.Errorf("%s could not be read from GitHub: %s", pr.Name(), row.Error))
	case row.State != "OPEN":
		return writes.WriteFail(http.StatusBadRequest, "", fmt.Errorf("%s is %s: only an open pull request can be merged", pr.Name(), strings.ToLower(row.State)))
	case row.Draft:
		return writes.WriteFail(http.StatusBadRequest, "", fmt.Errorf("%s is a draft: mark it ready for review first", pr.Name()))
	}
	if _, failed := p.Write(ctx, "merge", pr.Repo, pr.url(), pr.args("pr", "merge", mergeFlags[method]), ""); failed != nil {
		return *failed
	}
	return writes.WriteOK(mergeAnswer{ghWritten: pr.written(), Method: method, Merged: true}, "Merged "+pr.Name())
}
