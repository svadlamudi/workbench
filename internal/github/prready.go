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
	body, refused := p.readyBody(r)
	if refused != nil {
		return *refused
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
	listed, err := p.listedPR(ws, pr)
	if err != nil {
		return writes.WriteFail(http.StatusBadRequest, "", err)
	}
	done, _ := p.readyOne(ctx, pr, listed, false)
	return done
}

// readyBody is a Ready for review's JSON body, refused while GitHub is off, when not sent as JSON and
// when too large.
func (p *PROps) readyBody(r *http.Request) ([]byte, *writes.WriteDone) {
	fail := func(code int, err error) ([]byte, *writes.WriteDone) {
		d := writes.WriteFail(code, "", err)
		return nil, &d
	}
	if !p.o.S.Cfg.GithubOn() {
		return fail(http.StatusServiceUnavailable, ErrGitHubOff)
	}
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return fail(http.StatusBadRequest, errors.New("send the request as a JSON object"))
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, writes.MaxWriteBody+1))
	switch {
	case err != nil:
		return fail(http.StatusBadRequest, fmt.Errorf("cannot read the request: %w", err))
	case len(body) > writes.MaxWriteBody:
		return fail(http.StatusBadRequest, fmt.Errorf("the request is larger than %d bytes", writes.MaxWriteBody))
	}
	return body, nil
}

// listedPR is the workspace's own address of a pull request it lists, in its case, or why not.
func (p *PROps) listedPR(ws string, pr GHTarget) (string, error) {
	listed := p.workspacePRsOf(ws).PRs
	i := slices.IndexFunc(listed, func(u string) bool { return strings.EqualFold(u, pr.url()) })
	if i < 0 {
		return "", fmt.Errorf("%s is not one of this workspace's pull requests", pr.Name())
	}
	return listed[i], nil
}

// readyOne marks one pull request ready for review, once at a time, as GitHub has it read again: an
// open draft only. One ready already is refused, or, for Ready for review for all (readyAll), done
// with nothing to do: its answer says already, and gh does not run. why is a failure's reason
// without the pull request's name, as Ready for review for all words it.
func (p *PROps) readyOne(ctx context.Context, pr GHTarget, listed string, readyIsDone bool) (done writes.WriteDone, why string) {
	fail := func(code int, why string, err error) (writes.WriteDone, string) {
		return writes.WriteFail(code, "", err), why
	}
	release, ok := p.claimReady(pr.url())
	if !ok {
		return fail(http.StatusConflict, "being marked ready already", fmt.Errorf("%s is being marked ready for review already", pr.Name()))
	}
	defer release()
	switch row := p.Get(ctx, listed, false); {
	case row.Error != "":
		return fail(http.StatusBadGateway, "could not be read from GitHub: "+row.Error, fmt.Errorf("%s could not be read from GitHub: %s", pr.Name(), row.Error))
	case row.State != "OPEN":
		state := strings.ToLower(row.State)
		return fail(http.StatusBadRequest, state, fmt.Errorf("%s is %s: only an open draft can be marked ready for review", pr.Name(), state))
	case !row.Draft && readyIsDone:
		answer := pr.written()
		answer.Already = true
		return writes.WriteOK(answer, pr.Name()+" was ready for review already: nothing changed"), ""
	case !row.Draft:
		return fail(http.StatusBadRequest, "", fmt.Errorf("%s is not a draft: it is ready for review already", pr.Name()))
	}
	done = p.markReady(ctx, pr)
	return done, done.Text
}

// prReadyAllRequest is what Ready for review for all sends: the workspace whose PRs tab asks, and its
// drafts, in the order to mark them (the merge order).
type prReadyAllRequest struct {
	writes.WriteAction
	WS  string      `json:"ws"`
	PRs []prReadyPR `json:"prs"`
}

type prReadyPR struct {
	Repo   string `json:"repo"`
	Number int64  `json:"number"`
}

// prReadyAllAnswer is how Ready for review for all went: each pull request's answer, in the order
// asked, and, when one was not marked, how many were and why the others were not (readyAllError).
type prReadyAllAnswer struct {
	PRs   []prReadyAllPR `json:"prs"`
	Error string         `json:"error,omitempty"`
}

type prReadyAllPR struct {
	ghWritten
	Error string `json:"error,omitempty"`
}

func (p *PROps) handleReadyAll(w http.ResponseWriter, r *http.Request) {
	done := p.readyAll(r)
	if done.Code >= http.StatusInternalServerError {
		slog.Warn("Ready for review for all failed", "error", done.Text)
	}
	httpx.WriteJSONCode(w, done.Code, done.Answer)
}

// readyAll is POST /api/prs/ready-all {ws, prs: [{repo, number}]}: Ready for review for every draft
// of a workspace in one request, which a hold sends (CB.notify.hold). It checks the whole request
// before gh runs, refusing it whole (400): each pull request as Ready for review checks it, one the
// workspace lists, named once, 1 to maxPRs of them. Then it marks each in turn as Ready for review
// does (readyOne), one GitHub has ready already counted done, and goes on past one that fails: 200
// when all are ready, else the worst failure's status, its error naming the first that failed and
// how many were marked. A page that leaves meanwhile does not stop it halfway.
func (p *PROps) readyAll(r *http.Request) writes.WriteDone {
	body, refused := p.readyBody(r)
	if refused != nil {
		return *refused
	}
	req, err := writes.DecodeWrite[prReadyAllRequest](body, "gh_pr_ready_all")
	var ws string
	if err == nil {
		ws, err = prWorkspacePath(req.WS)
	}
	if err == nil && (len(req.PRs) == 0 || len(req.PRs) > maxPRs) {
		err = fmt.Errorf("name 1 to %d pull requests", maxPRs)
	}
	prs, listed := make([]GHTarget, len(req.PRs)), make([]string, len(req.PRs))
	for i := 0; err == nil && i < len(req.PRs); i++ {
		prs[i], err = ghPRRequest{Repo: req.PRs[i].Repo, Number: req.PRs[i].Number}.check()
	}
	if err != nil {
		return writes.WriteFail(http.StatusBadRequest, "", err)
	}
	ctx := context.WithoutCancel(r.Context())
	checked := map[string]bool{}
	for _, pr := range prs {
		if checked[strings.ToLower(pr.Repo)] {
			continue
		}
		checked[strings.ToLower(pr.Repo)] = true
		if failed := p.checkRepo(ctx, pr.Repo); failed != nil {
			return *failed
		}
	}
	seen := map[string]bool{}
	for i := 0; err == nil && i < len(prs); i++ {
		if listed[i], err = p.listedPR(ws, prs[i]); err == nil && seen[strings.ToLower(listed[i])] {
			err = fmt.Errorf("%s is named twice", prs[i].Name())
		}
		seen[strings.ToLower(listed[i])] = true
	}
	if err != nil {
		return writes.WriteFail(http.StatusBadRequest, "", err)
	}
	answer := prReadyAllAnswer{PRs: make([]prReadyAllPR, len(prs))}
	code := http.StatusOK
	var failed []readyFailed
	for i, pr := range prs {
		done, why := p.readyOne(ctx, pr, listed[i], true)
		written, ok := done.Answer.(ghWritten)
		if done.Code == http.StatusOK && ok {
			answer.PRs[i] = prReadyAllPR{ghWritten: written}
			continue
		}
		if done.Code == http.StatusOK {
			why = "marked, but its answer was not read"
			done = writes.WriteFail(http.StatusInternalServerError, "", fmt.Errorf("%s was marked, but its answer was not read", pr.Name()))
		}
		answer.PRs[i] = prReadyAllPR{ghWritten: pr.written(), Error: done.Text}
		code = max(code, done.Code)
		failed = append(failed, readyFailed{pr, why})
	}
	if code == http.StatusOK {
		return writes.WriteOK(answer, fmt.Sprintf("Marked %d ready for review", len(prs)))
	}
	answer.Error = readyAllError(len(prs), failed)
	return writes.WriteDone{Code: code, Answer: answer, Text: answer.Error}
}

type readyFailed struct {
	pr  GHTarget
	why string
}

// readyAllError is a partial Ready for review for all in words (CONTRACT section 7), after its hold's
// lead "Not all marked ready": how many were marked, then each one left with why, named as the PRs
// tab names it, "1 of 2 marked · api#12: closed"; with none marked for one reason alike, that reason
// alone, "0 of 2 marked · <why>". One draft's (lead "Not marked ready") is its why alone.
func readyAllError(of int, failed []readyFailed) string {
	if of == 1 {
		return failed[0].why
	}
	head := fmt.Sprintf("%d of %d marked", of-len(failed), of)
	if len(failed) == of && !slices.ContainsFunc(failed, func(f readyFailed) bool { return f.why != failed[0].why }) {
		return head + " · " + failed[0].why
	}
	parts := []string{head}
	for _, f := range failed {
		_, short, _ := strings.Cut(f.pr.Repo, "/")
		parts = append(parts, fmt.Sprintf("%s#%d: %s", short, f.pr.Number, f.why))
	}
	return strings.Join(parts, " · ")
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
