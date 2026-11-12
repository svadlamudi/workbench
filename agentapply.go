//go:build darwin || linux

package main

import (
	"bytes"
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

// A card of the agent's writes to Jira and GitHub (jirawrite.go, ghwrite.go) applies once, whatever
// the page does: its route names the card, ?conv=<conversation>&ref=<proposal> (applyWrite), and
// before twg or gh runs, the conversation records an outcome of the card that says it is being
// applied (agentMessage.Applying), which GET /api/agent/session shows every tab and for which any
// other apply of the card is refused (409). When the write ends, the route records how it went in its
// place itself, in words (writeDone), though the page that asked left, as the conversation's last
// message, so that the agent's next turn is told of it. Workbench stopping meanwhile leaves it
// unknown, which the conversation says once Workbench loads it again (settleApplying). POST
// /api/agent/applied records no outcome of a write but a dismissal of a card no apply claimed, and
// none for a card a write claimed (agentConv.takes). A write runs knowing whose card it applies
// (writeScopeOf): a workspace's GitHub write goes to that workspace's repos alone (ghwrite.go's
// checkRepo).

// writeDone is how a write went: its route's status and answer, and what became of its card, in
// words, as the card shows it and as the agent's next turn is told it.
type writeDone struct {
	code   int
	answer any
	text   string
}

// writeOK is a write that went through, answering answer, which text words.
func writeOK(answer any, text string) writeDone { return writeDone{http.StatusOK, answer, text} }

// writeFail is a write refused or failed with err, code its status, the issue it names when it names
// one (key).
func writeFail(code int, key string, err error) writeDone {
	return writeDone{code, writeFailed{Key: key, Error: err.Error()}, err.Error()}
}

// applyWrite runs a write route for the card it applies, named by conv and ref in the query: a JSON
// body, the card claimed (claimCard), then write, handed the body and a context that tells whose card
// it is (writeScopeOf), whose answer the route sends and whose outcome the card records, though the
// page that asked left (finishCard).
func applyWrite(w http.ResponseWriter, r *http.Request, s *server, action string, write func(ctx context.Context, body []byte) writeDone) {
	a := agentsOf(s)
	q := r.URL.Query()
	conv, ref := q.Get("conv"), q.Get("ref")
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	switch {
	case a == nil:
		writeFailure(w, http.StatusServiceUnavailable, "", errors.New("the Agent tab is off on this server, and a write applies one of its cards"))
		return
	case conv == "" || ref == "":
		writeFailure(w, http.StatusBadRequest, "", errors.New("name the card the write applies: ?conv=<conversation>&ref=<proposal>"))
		return
	case mt != "application/json":
		writeFailure(w, http.StatusBadRequest, "", errors.New("send the request as a JSON object"))
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxWriteBody+1))
	if err != nil {
		writeFailure(w, http.StatusBadRequest, "", fmt.Errorf("cannot read the request: %w", err))
		return
	}
	finish, scope, code, err := a.claimCard(conv, ref, action, body)
	if err != nil {
		writeFailure(w, code, "", err)
		return
	}
	var done writeDone
	if len(body) > maxWriteBody {
		done = writeFail(http.StatusBadRequest, "", fmt.Errorf("the request is larger than %d bytes", maxWriteBody))
	} else {
		ctx := context.WithValue(context.WithoutCancel(r.Context()), writeScopeKey{}, scope) // a client that leaves does not stop a write halfway
		done = write(ctx, body)
	}
	finish(done.code == http.StatusOK, done.text)
	if done.code >= http.StatusInternalServerError {
		slog.Warn("a write failed", "action", action, "error", done.text)
	}
	writeJSONCode(w, done.code, done.answer)
}

// decodeWrite decodes a write's body: one JSON object of the route's fields alone, its action, when it
// names one, the route's own.
func decodeWrite[T interface{ actionName() string }](body []byte, action string) (T, error) {
	var req T
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		return req, fmt.Errorf("bad JSON body: %w", err)
	}
	if dec.More() {
		return req, errors.New("bad JSON body: one object only")
	}
	if a := req.actionName(); a != "" && a != action {
		return req, fmt.Errorf("this route makes %s, not %s", action, a)
	}
	return req, nil
}

// claimCard marks a card of a conversation as being applied, its write action asked with body: 404
// for a conversation not kept; 400 for a ref that names no answer of it, or a write its scope does
// not offer; 409 for a card applied, being applied, dismissed or refused. It answers how to record the
// write's end, and whose card it is (scopeOf).
func (a *agents) claimCard(convID, ref, action string, body []byte) (finish func(ok bool, text string), scope writeScope, code int, err error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	c := a.conversations()[convID]
	switch {
	case c == nil:
		return nil, scope, http.StatusNotFound, errors.New("unknown conversation")
	case !agentRefRe.MatchString(ref) || !c.answers(ref):
		return nil, scope, http.StatusBadRequest, fmt.Errorf("bad ref %q: no proposal of this conversation", ref)
	case !slices.Contains(a.actions(c), action):
		return nil, scope, http.StatusBadRequest, fmt.Errorf("this conversation's agent proposes no %s", action)
	}
	if prior := c.outcomeOf(ref); prior != nil {
		return nil, scope, http.StatusConflict, cardTaken(*prior)
	}
	no := false
	m := agentMessage{ID: randomHex(4), Role: agentApplied, At: a.now().UTC(), Ref: ref, Action: agentCardAction(action, body), OK: &no, Applying: true}
	c.Messages = append(c.Messages, m)
	c.trim(agentMaxMessages)
	c.Updated = m.At
	if err := a.save(c); err != nil {
		slog.Warn("cannot keep an agent conversation", "conversation", c.ID, "error", err)
	}
	return func(ok bool, text string) { a.finishCard(convID, m, ok, text) }, c.scopeOf(), 0, nil
}

// writeScope is whose card a write applies: a workspace's, at root, or the board's or the Today page's
// (workspace false), which write to any repo Workbench knows; or, with tab, no card's but a click on
// the PRs tab of the workspace at root, which writes to any repo Workbench knows and to the
// workspace's own (ghthread.go, reviewgithub.go).
type writeScope struct {
	workspace bool
	root      string
	tab       bool
}

// writeScopeKey keys a write's writeScope in its context.
type writeScopeKey struct{}

// writeScopeOf is whose card a write's context applies; the board's for a context that names none.
func writeScopeOf(ctx context.Context) writeScope {
	s, _ := ctx.Value(writeScopeKey{}).(writeScope)
	return s
}

// scopeOf is whose cards a conversation's are: a workspace's, at its root, or the board's or the
// Today page's.
func (c *agentConv) scopeOf() writeScope {
	if fixedScope(c.Scope) {
		return writeScope{}
	}
	return writeScope{workspace: true, root: c.Root}
}

// finishCard records how a card's write went in place of the outcome claimCard recorded, m, as the
// conversation's last message.
func (a *agents) finishCard(convID string, m agentMessage, ok bool, text string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	c := a.conversations()[convID]
	if c == nil {
		return
	}
	c.Messages = slices.DeleteFunc(c.Messages, func(x agentMessage) bool { return x.ID == m.ID })
	m.At, m.OK, m.Text, m.Applying = a.now().UTC(), &ok, clipText(text, agentMaxResult), false
	c.Messages = append(c.Messages, m)
	c.trim(agentMaxMessages)
	c.Updated = m.At
	if err := a.save(c); err != nil {
		slog.Warn("cannot keep an agent conversation", "conversation", c.ID, "error", err)
	}
}

// answers reports whether a ref names a block of an answer of the conversation: its answer's id.
func (c *agentConv) answers(ref string) bool {
	id, _, _ := strings.Cut(ref, ".")
	return slices.ContainsFunc(c.Messages, func(m agentMessage) bool { return m.ID == id && m.Role == agentAnswer })
}

// outcomeOf is what last became of a proposal of the conversation, nil for nothing yet.
func (c *agentConv) outcomeOf(ref string) *agentMessage {
	for i := len(c.Messages) - 1; i >= 0; i-- {
		if m := &c.Messages[i]; m.Role == agentApplied && m.Ref == ref {
			return m
		}
	}
	return nil
}

// takes says why the conversation refuses an outcome the page tells, nil for none: a write's card is
// recorded by its route as it applies it, so that the page tells no outcome of it but its dismissal,
// and none at all once an apply claimed it; a refusal is told once, then its dismissal.
func (c *agentConv) takes(m agentMessage) error {
	prior := c.outcomeOf(m.Ref)
	switch {
	case prior != nil && (prior.Applying || isWriteAction(prior.Action) && !prior.Dismissed && !prior.Refused):
		return cardTaken(*prior)
	case prior != nil && prior.Refused && m.Refused && !m.Dismissed:
		return errors.New("the page told this proposal's refusal already")
	case isWriteAction(m.Action) && !m.Dismissed && !m.Refused:
		return errors.New("Workbench records how a write to Jira or GitHub went itself, as it applies it")
	}
	return nil
}

// cardTaken is why a card cannot be applied: what became of it already.
func cardTaken(m agentMessage) error {
	switch {
	case m.Applying:
		return errors.New("this card is being applied already")
	case m.Refused:
		return errors.New("Workbench refused this card: " + m.Text)
	case m.Dismissed:
		return errors.New("this card was dismissed")
	case m.OK != nil && *m.OK:
		return errors.New("this card was applied already: " + m.Text)
	}
	return errors.New("this card was applied already, and failed: " + m.Text)
}

// isWriteAction reports whether an action, as kept, is one of the writes to Jira or GitHub.
func isWriteAction(raw json.RawMessage) bool {
	var act struct {
		Action string `json:"action"`
	}
	return json.Unmarshal(raw, &act) == nil && slices.Contains(agentWriteActions, act.Action)
}

// agentCardAction is the action a card's write records, as the agent's next turn is told of it: the
// write's body, its action the route's, its long texts cut (agentShortAction).
func agentCardAction(action string, body []byte) json.RawMessage {
	fields := map[string]json.RawMessage{}
	if json.Unmarshal(body, &fields) != nil || len(body) > agentMaxAction {
		fields = map[string]json.RawMessage{}
	}
	name, _ := json.Marshal(action)
	fields["action"] = name
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if enc.Encode(fields) != nil {
		b.Reset()
		b.WriteString(`{"action":` + string(name) + `}`)
	}
	return json.RawMessage(agentShortAction(bytes.TrimSpace(b.Bytes())))
}

// settleApplying records the cards Workbench was applying a write for when it stopped: how it went is
// unknown, which each one's outcome says, as the conversation's last message, so that the agent's
// next turn is told of it.
func (c *agentConv) settleApplying() {
	var settled []agentMessage
	c.Messages = slices.DeleteFunc(c.Messages, func(m agentMessage) bool {
		if m.Applying {
			settled = append(settled, m)
		}
		return m.Applying
	})
	for _, m := range settled {
		no := false
		m.Applying, m.OK, m.Text = false, &no, agentUnknownOutcome(m.Action)
		c.Messages = append(c.Messages, m)
	}
}

// agentUnknownOutcome is the outcome of a write Workbench stopped during: it may have gone through.
func agentUnknownOutcome(action json.RawMessage) string {
	where := "Jira"
	var act struct {
		Action string `json:"action"`
	}
	if json.Unmarshal(action, &act) == nil && strings.HasPrefix(act.Action, "gh_") {
		where = "GitHub"
	}
	return "Workbench stopped while applying it, so how it went is unknown: it may have gone through. Look in " + where + " before asking for it again"
}

// upperFirst is s with its first letter in upper case.
func upperFirst(s string) string {
	for _, r := range s {
		return strings.ToUpper(string(r)) + s[len(string(r)):]
	}
	return s
}
