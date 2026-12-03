//go:build darwin || linux

package main

// ghthread.go: the PRs tab's answers to a review thread on GitHub, registered with the GitHub writes
// (ghwrite.go), for any workspace whose PRs tab lists the pull request: a ticket's space, a PR space,
// a review space.
//   - POST /api/github/pr/thread/reply {ws, url, thread, body} replies to the thread with the
//     GraphQL mutation addPullRequestReviewThreadReply; {url, repo, number, thread, reply}, reply the
//     new comment's address on GitHub ("" when gh printed none).
//   - POST /api/github/pr/thread/resolve {ws, url, thread, resolved} resolves the thread
//     (resolveReviewThread), or with resolved false unresolves it (unresolveReviewThread); {url, repo,
//     number, thread, resolved}.
//
// Each goes through the GitHub write gate as Ready for review does (prready.go): no card names it, the
// tab's own click standing in for a card's apply. Before gh runs it refuses (400 {error}) what is no
// JSON object of those fields alone, a workspace that is no absolute path, a pull request on another
// host than github.com or that the workspace's PRs tab does not list (workspacePRsOf), a thread id not
// in GitHub's shape, one the pull request's feedback (kept, else read now) does not hold, a reply that
// is no text of at most 64 KiB, and a repo Workbench does not write to from the tab (checkRepo: one it
// knows, or of the workspace); a feedback that cannot be read refuses it 502. gh runs as the other
// writes run it (ghWrite: exec arguments, no prompt), the reply's text on its stdin (-F body=@-), never
// in an argument; it failing answers 502 {error} in gh's words, and while GitHub is off every route
// answers 503 {error} (errGitHubOff). Done, Workbench forgets what it kept of the pull request, its row
// and its feedback, so that the tab's next read shows the reply or the thread's state, and the inbox
// reads GitHub again.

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
	writeAction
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

func (p *prOps) handleThreadReply(w http.ResponseWriter, r *http.Request) {
	p.answerTab(w, "reply", p.threadFromTab(r, true))
}

func (p *prOps) handleThreadResolve(w http.ResponseWriter, r *http.Request) {
	p.answerTab(w, "resolve", p.threadFromTab(r, false))
}

// answerTab answers a write of the PRs tab, logging one that failed on Workbench's side or GitHub's.
func (p *prOps) answerTab(w http.ResponseWriter, what string, done writeDone) {
	if done.code >= http.StatusInternalServerError {
		slog.Warn("a PRs tab write failed", "write", what, "error", done.text)
	}
	writeJSONCode(w, done.code, done.answer)
}

// tabBody reads a write of the PRs tab: a JSON body of at most maxWriteBody bytes, while GitHub is on.
func (p *prOps) tabBody(r *http.Request) ([]byte, *writeDone) {
	fail := func(code int, err error) ([]byte, *writeDone) { done := writeFail(code, "", err); return nil, &done }
	if !p.o.s.cfg.githubOn() {
		return fail(http.StatusServiceUnavailable, errGitHubOff)
	}
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return fail(http.StatusBadRequest, errors.New("send the request as a JSON object"))
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxWriteBody+1))
	switch {
	case err != nil:
		return fail(http.StatusBadRequest, fmt.Errorf("cannot read the request: %w", err))
	case len(body) > maxWriteBody:
		return fail(http.StatusBadRequest, fmt.Errorf("the request is larger than %d bytes", maxWriteBody))
	}
	return body, nil
}

// tabContext is the context of a write of the PRs tab of the workspace at ws: one a page that leaves
// does not stop halfway, writing to the repos Workbench knows and to the workspace's own (writesTo).
func tabContext(r *http.Request, ws string) context.Context {
	return context.WithValue(context.WithoutCancel(r.Context()), writeScopeKey{}, writeScope{root: ws, tab: true})
}

// tabPR checks a pull request a write of the PRs tab names: a pull request's address on github.com
// that the workspace's tab lists, answered as the tab lists it.
func (p *prOps) tabPR(ws, url string) (ghTarget, string, error) {
	if !validPRURL(url) {
		return ghTarget{}, "", fmt.Errorf("url %.200q is not a pull request's address", url)
	}
	host, owner, repo, number := prParts(url)
	if host != inboxHost {
		return ghTarget{}, "", fmt.Errorf("%s is not on %s", url, inboxHost)
	}
	pr := ghTarget{repo: owner + "/" + repo, number: int64(number)}
	if _, err := ghRepo(pr.repo); err != nil {
		return ghTarget{}, "", err
	}
	listed := p.workspacePRsOf(ws).PRs
	i := slices.IndexFunc(listed, func(u string) bool { return strings.EqualFold(u, url) })
	if i < 0 {
		return ghTarget{}, "", fmt.Errorf("%s is not one of this workspace's pull requests", pr.name())
	}
	return pr, listed[i], nil
}

// threadFromTab checks a reply to a thread (reply) or a change of its state, and makes it.
func (p *prOps) threadFromTab(r *http.Request, reply bool) writeDone {
	body, failed := p.tabBody(r)
	if failed != nil {
		return *failed
	}
	action := map[bool]string{true: "gh_pr_thread_reply", false: "gh_pr_thread_resolve"}[reply]
	req, err := decodeWrite[ghThreadRequest](body, action)
	var ws, listed string
	var pr ghTarget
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
		err = writeText("body", req.Body, maxGitHubText)
	case req.Body != "":
		err = errors.New("resolving a thread sends no body: reply by its own route")
	case req.Resolved == nil:
		err = errors.New("resolved must be true or false")
	}
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	ctx := tabContext(r, ws)
	if failed := p.checkRepo(ctx, pr.repo); failed != nil {
		return *failed
	}
	f := p.getFeedback(ctx, listed, false)
	if f.Error != "" {
		return writeFail(http.StatusBadGateway, "", fmt.Errorf("%s's review threads could not be read from GitHub: %s", pr.name(), f.Error))
	}
	if !slices.ContainsFunc(f.Items, func(it prItem) bool { return it.Kind == prItemThread && it.ID == req.Thread }) {
		return writeFail(http.StatusBadRequest, "", fmt.Errorf("%s has no review thread %s: get its feedback again", pr.name(), req.Thread))
	}
	answer := ghThreadWritten{ghWritten: pr.written(), Thread: req.Thread}
	if reply {
		args := []string{"api", "graphql", "-f", "query=" + ghThreadReplyMutation, "-f", "thread=" + req.Thread, "-F", "body=@-"}
		out, failed := p.write(ctx, "thread reply", pr.repo, listed, args, req.Body)
		if failed != nil {
			return *failed
		}
		answer.Reply = threadReplyURL(out.stdout)
		return writeOK(answer, "Replied on "+pr.name())
	}
	mutation, words := ghThreadResolveMutation, "Resolved a thread of "
	if !*req.Resolved {
		mutation, words = ghThreadUnresolveMutation, "Unresolved a thread of "
	}
	if _, failed := p.write(ctx, "thread resolve", pr.repo, listed, []string{"api", "graphql", "-f", "query=" + mutation, "-f", "thread=" + req.Thread}, ""); failed != nil {
		return *failed
	}
	answer.Resolved = req.Resolved
	return writeOK(answer, words+pr.name())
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

// writeScopeKey keys a write's writeScope in its context.
type writeScopeKey struct{}
