package review

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
)

// DraftResolution is what the agent did with a comment of a round: its words, the tests or
// captures that show it, whether its own check verified it, whether it declined the comment, and
// the round whose outcome said so (roundoutcome.go, 0 when set otherwise).
type DraftResolution struct {
	Did      string   `json:"did,omitempty"`
	Evidence []string `json:"evidence,omitempty"`
	Verified bool     `json:"verified,omitempty"`
	Declined bool     `json:"declined,omitempty"`
	Round    int      `json:"round,omitempty"`
}

var (
	DraftTriages    = []string{"you", "agent", "fyi"}
	DraftReasons    = []string{"product call", "reviewers disagree", "plan conflict", "customer copy", "security", "unproven", "blocking", "question"}
	DraftSeverities = []string{"blocking", "point", "question", "nit"}
)

const (
	draftMaxDid      = 2000
	draftMaxEvidence = 20
)

// draftFields are the triage fields a request sets on a comment; nil leaves one as it is. Restore
// puts back the agent's words a user edit replaced.
type draftFields struct {
	Triage     *string          `json:"triage"`
	Reason     *string          `json:"reason"`
	Severity   *string          `json:"severity"`
	Out        *bool            `json:"out"`
	Seen       *bool            `json:"seen"`
	Restore    bool             `json:"restore"`
	Resolution *DraftResolution `json:"resolution"`
	ReplyTo    string           `json:"replyTo"` // a new draft's: the sent comment it answers (add checks it)
}

func oneOf(field string, v *string, allowed []string) error {
	if v == nil || *v == "" || slices.Contains(allowed, *v) {
		return nil
	}
	return fmt.Errorf("bad %s %q: one of %s", field, *v, strings.Join(allowed, ", "))
}

func (f draftFields) check() error {
	if err := cmp.Or(oneOf("triage", f.Triage, DraftTriages), oneOf("reason", f.Reason, DraftReasons), oneOf("severity", f.Severity, DraftSeverities)); err != nil {
		return err
	}
	if r := f.Resolution; r != nil {
		switch {
		case len(r.Did) > draftMaxDid:
			return fmt.Errorf("the resolution's did is %d bytes, at most %d", len(r.Did), draftMaxDid)
		case len(r.Evidence) > draftMaxEvidence:
			return fmt.Errorf("the resolution has %d evidence items, at most %d", len(r.Evidence), draftMaxEvidence)
		}
	}
	return nil
}

// newDraft sets a new comment's triage fields; a nit is left out unless the request says otherwise.
func (f draftFields) newDraft(c ReviewComment) ReviewComment {
	f.apply(&c, c.Author)
	c.ReplyTo = f.ReplyTo
	if c.Severity == "nit" && f.Out == nil {
		c.Out = true
	}
	return c
}

// apply sets the fields a request names on c, by the agent named (or "you"); a triage set by anyone
// but the comment's author records who moved it.
func (f draftFields) apply(c *ReviewComment, by string) {
	by = cmp.Or(by, "you")
	if f.Triage != nil {
		if *f.Triage != c.Triage && by != cmp.Or(c.Author, "you") {
			c.TriagedBy = by
		}
		c.Triage = *f.Triage
	}
	if f.Reason != nil {
		c.Reason = *f.Reason
	}
	if f.Severity != nil {
		c.Severity = *f.Severity
	}
	if f.Out != nil {
		c.Out = *f.Out
	}
	if f.Seen != nil {
		c.Seen = *f.Seen
	}
	if f.Resolution != nil {
		r := *f.Resolution
		r.Did = strings.TrimSpace(r.Did)
		r.Evidence = slices.DeleteFunc(slices.Clone(r.Evidence), func(s string) bool { return strings.TrimSpace(s) == "" })
		c.Resolution = &r
	}
}

// edited keeps an agent's words before the user's first edit of its draft, and restore puts them back.
func (f draftFields) edited(c *ReviewComment, was ReviewComment, by string, body *string) {
	switch {
	case f.Restore && c.Original != "":
		c.Body, c.Original = c.Original, ""
	case body != nil && by == "" && was.Author != "" && c.Original == "" && *body != was.Body:
		c.Original = was.Body
	}
}

// leftOut reports whether a draft never sent stays out of the rounds and of GitHub.
func (c ReviewComment) leftOut() bool {
	return c.Out && c.Round == 0 && (c.Status == ReviewDraft || c.Status == ReviewOutdated)
}
