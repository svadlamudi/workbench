//go:build darwin || linux

package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"slices"
	"strings"

	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/writes"
)

// The GraphQL mutations of a thread's answers; the values go as typed fields, never into the query.
const (
	ghThreadReplyMutation = `mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) { comment { id url } }
}`
	ghThreadResolveMutation = `mutation($thread: ID!) {
  resolveReviewThread(input: {threadId: $thread}) { thread { id isResolved } }
}`
	ghThreadUnresolveMutation = `mutation($thread: ID!) {
  unresolveReviewThread(input: {threadId: $thread}) { thread { id isResolved } }
}`
)

// ghThreadRequest is what the PRs tab sends of a thread: the workspace whose tab asks, the pull
// request's address and the thread's id, as GET /api/prs/feedback gave it; a reply's text or the
// state to put it in.
type ghThreadRequest struct {
	writes.WriteAction
	WS       string `json:"ws"`
	URL      string `json:"url"`
	Thread   string `json:"thread"`
	Body     string `json:"body"`
	Resolved *bool  `json:"resolved"`
}

// ghThreadWritten is a thread's answer: the pull request's, the thread's id, and the reply's address
// or the thread's state.
type ghThreadWritten struct {
	ghWritten
	Thread   string `json:"thread"`
	Reply    string `json:"reply,omitempty"`
	Resolved *bool  `json:"resolved,omitempty"`
}

func (p *PROps) handleThreadReply(w http.ResponseWriter, r *http.Request) {
	p.answerTab(w, "reply", p.threadFromTab(r, true))
}

func (p *PROps) handleThreadResolve(w http.ResponseWriter, r *http.Request) {
	p.answerTab(w, "resolve", p.threadFromTab(r, false))
}

// answerTab answers a write of the PRs tab, logging one that failed on Workbench's side or GitHub's.
func (p *PROps) answerTab(w http.ResponseWriter, what string, done writes.WriteDone) {
	if done.Code >= http.StatusInternalServerError {
		slog.Warn("a PRs tab write failed", "write", what, "error", done.Text)
	}
	httpx.WriteJSONCode(w, done.Code, done.Answer)
}

// tabBody reads a write of the PRs tab: a JSON body of at most MaxWriteBody bytes, while GitHub is on.
func (p *PROps) tabBody(r *http.Request) ([]byte, *writes.WriteDone) {
	fail := func(code int, err error) ([]byte, *writes.WriteDone) {
		done := writes.WriteFail(code, "", err)
		return nil, &done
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

// TabContext is the context of a write of the PRs tab of the workspace at ws: one a page that leaves
// does not stop halfway, writing to the repos Workbench knows and to the workspace's own (writesTo).
func TabContext(r *http.Request, ws string) context.Context {
	return context.WithValue(context.WithoutCancel(r.Context()), writes.WriteScopeKey{}, writes.WriteScope{Root: ws, Tab: true})
}

// tabPR checks a pull request a write of the PRs tab names: a pull request's address on github.com
// that the workspace's tab lists, answered as the tab lists it.
func (p *PROps) tabPR(ws, url string) (GHTarget, string, error) {
	if !keys.ValidPRURL(url) {
		return GHTarget{}, "", fmt.Errorf("url %.200q is not a pull request's address", url)
	}
	host, owner, repo, number := keys.PRParts(url)
	if host != InboxHost {
		return GHTarget{}, "", fmt.Errorf("%s is not on %s", url, InboxHost)
	}
	pr := GHTarget{Repo: owner + "/" + repo, Number: int64(number)}
	if _, err := keys.GHRepo(pr.Repo); err != nil {
		return GHTarget{}, "", err
	}
	listed := p.workspacePRsOf(ws).PRs
	i := slices.IndexFunc(listed, func(u string) bool { return strings.EqualFold(u, url) })
	if i < 0 {
		return GHTarget{}, "", fmt.Errorf("%s is not one of this workspace's pull requests", pr.Name())
	}
	return pr, listed[i], nil
}

// threadFromTab checks a reply to a thread (reply) or a change of its state, and makes it.
func (p *PROps) threadFromTab(r *http.Request, reply bool) writes.WriteDone {
	body, failed := p.tabBody(r)
	if failed != nil {
		return *failed
	}
	action := map[bool]string{true: "gh_pr_thread_reply", false: "gh_pr_thread_resolve"}[reply]
	req, err := writes.DecodeWrite[ghThreadRequest](body, action)
	var ws, listed string
	var pr GHTarget
	if err == nil {
		ws, err = prWorkspacePath(req.WS)
	}
	if err == nil {
		pr, listed, err = p.tabPR(ws, req.URL)
	}
	switch {
	case err != nil:
	case !feedbackIDRe.MatchString(req.Thread):
		err = fmt.Errorf("thread %.200q is not a review thread's id", req.Thread)
	case reply && req.Resolved != nil:
		err = errors.New("a reply has no resolved: resolve the thread by its own route")
	case reply:
		err = writes.WriteText("body", req.Body, MaxGitHubText)
	case req.Body != "":
		err = errors.New("resolving a thread sends no body: reply by its own route")
	case req.Resolved == nil:
		err = errors.New("resolved must be true or false")
	}
	if err != nil {
		return writes.WriteFail(http.StatusBadRequest, "", err)
	}
	ctx := TabContext(r, ws)
	if failed := p.checkRepo(ctx, pr.Repo); failed != nil {
		return *failed
	}
	f := p.getFeedback(ctx, listed, false)
	if f.Error != "" {
		return writes.WriteFail(http.StatusBadGateway, "", fmt.Errorf("%s's review threads could not be read from GitHub: %s", pr.Name(), f.Error))
	}
	if !slices.ContainsFunc(f.Items, func(it PRItem) bool { return it.Kind == prItemThread && it.ID == req.Thread }) {
		return writes.WriteFail(http.StatusBadRequest, "", fmt.Errorf("%s has no review thread %s: get its feedback again", pr.Name(), req.Thread))
	}
	answer := ghThreadWritten{ghWritten: pr.written(), Thread: req.Thread}
	if reply {
		args := []string{"api", "graphql", "-f", "query=" + ghThreadReplyMutation, "-f", "thread=" + req.Thread, "-F", "body=@-"}
		out, failed := p.Write(ctx, "thread reply", pr.Repo, listed, args, req.Body)
		if failed != nil {
			return *failed
		}
		answer.Reply = threadReplyURL(out.Stdout)
		return writes.WriteOK(answer, "Replied on "+pr.Name())
	}
	mutation, words := ghThreadResolveMutation, "Resolved a thread of "
	if !*req.Resolved {
		mutation, words = ghThreadUnresolveMutation, "Unresolved a thread of "
	}
	if _, failed := p.Write(ctx, "thread resolve", pr.Repo, listed, []string{"api", "graphql", "-f", "query=" + mutation, "-f", "thread=" + req.Thread}, ""); failed != nil {
		return *failed
	}
	answer.Resolved = req.Resolved
	return writes.WriteOK(answer, words+pr.Name())
}

// threadReplyURL is the address of the comment addPullRequestReviewThreadReply made, as gh printed
// GitHub's answer; "" when it printed none.
func threadReplyURL(out []byte) string {
	var a struct {
		Data struct {
			Reply struct {
				Comment struct {
					URL string `json:"url"`
				} `json:"comment"`
			} `json:"addPullRequestReviewThreadReply"`
		} `json:"data"`
	}
	if json.Unmarshal(out, &a) != nil || !strings.HasPrefix(a.Data.Reply.Comment.URL, "https://") {
		return ""
	}
	return a.Data.Reply.Comment.URL
}
