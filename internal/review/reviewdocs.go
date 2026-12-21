//go:build darwin || linux

package review

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/writes"
)

// Comments on a ticket's docs (jira.go's DocRole: its plans, an nt- item's brief, its QA reports and
// its hand-off) are kept in a ticket workspace's review beside its comments on lines and on captures,
// as kind commentDoc: lines of the doc, as a comment on code is on lines of a file, their text the
// anchor. A doc is named by the ticket's key and its file name, never by a path: the review finds it
// where FindTicketDoc does, the space's docs first (ticketdocs.go), each time it anchors the comment
// again, so a doc moved to the space takes its comments along. Plans keep a passage's words while its
// lines change, so a passage is found again by docLocate, which looks past list numbers, task boxes,
// white space and line wrapping, under its own heading first. A comment whose passage is found nowhere
// is outdated (passageChanged), as is one whose doc is in neither folder (docMissing), and one sent on
// a QA report once a later run has reported since its round reached the agent (reportSuperseded), as
// reports are never edited; until they are back. Rounds send them as they send the others: a round of
// everything with those, a round of the plan (scope plan) or of the QA reports and the hand-off (scope
// reports) alone or with other kinds, a round of repos or files never; an approval of everything
// resolves them.

// commentDoc is the kind of a comment on a ticket's doc (reviewDoc): lines of its plan, an nt- item's
// brief, a QA report or its hand-off, rather than of a file of the workspace.
const commentDoc = "doc"

// Why a comment on a doc is outdated (reviewDoc.Gone).
const (
	passageChanged   = "changed"    // its passage is nowhere in its doc
	docMissing       = "missing"    // no docs folder of the ticket holds its doc
	reportSuperseded = "superseded" // a later QA run reported after its round reached the agent
)

const (
	reviewMaxQuote   = 1 << 10 // the words a reviewer selected, as kept
	reviewMaxHeading = 1 << 10 // the headings a passage sits under, as kept
	reviewMaxDocName = 255     // a doc's file name
	headingSep       = " › "   // between the headings of a passage's path
)

// The feedback file's words for comments on docs.
const (
	codeCoverage    = "the code"                        // what a round with scope code covers
	planCoverage    = "the plan"                        // what a round with scope plan covers
	reportsCoverage = "the QA reports and the hand-off" // what a round with scope reports covers
	planIntro       = "These comments are on the plan, not on code. Each names the plan and the lines of the passage it is on, " +
		"the headings the passage sits under, the plan's path, the words the reviewer selected when they selected some, and the passage. " +
		"Revise the plan in place where a comment asks for a change, adding each change to its Revisions section, and change and QA the " +
		"work the revision changes; a comment on the brief goes into the plan, or for an item without a plan file into the hand-off, the " +
		"brief staying as written. Answer each comment by the plan's name and lines in the hand-off's Review round section, or in your " +
		"report of the round while there is no hand-off."
	planOutdatedIntro = "The passages these comments were left on have changed since, or their plan is gone: each quotes the passage as " +
		"the reviewer read it. Check whether each comment still applies."
	reportsIntro = "These comments are on the QA reports and the hand-off, not on code. Each names the document and the lines of the " +
		"passage it is on, the headings the passage sits under, the document's path, the words the reviewer selected when they selected " +
		"some, and the passage. Never edit a QA report: recheck what a comment doubts in this round's QA run, whose report answers each " +
		"under Review comments. Correct the hand-off where a comment shows it wrong. Answer each comment by the document's name and lines " +
		"in the hand-off's Review round section, or in your report of the round while there is no hand-off."
	reportsOutdatedIntro = "The passages these comments were left on have changed since, their document is gone, or a later QA run has " +
		"reported since: each quotes the passage as the reviewer read it. Check whether each comment still applies; a later run's Review " +
		"comments may answer it."
	codeLeftOutEarlyLine = "The reviewer is still reviewing the code: change what these comments need, and name the files you changed " +
		"where you answer the comments: the hand-off's Review round section, or your report of the round while there is no hand-off."
	// mediaIntroEarly is mediaIntro for a round recorded before the hand-off, right however late it is read.
	mediaIntroEarly = "These comments are on QA captures, not on lines of code. Each names the capture, the spot the reviewer marked in pixels " +
		"from its top left, and an annotated copy, the whole capture with that spot drawn in pink: open the annotated copy with Read. Change the " +
		"code each comment needs, capture that state's after evidence again under the same name on the redeployed build, and answer each " +
		"comment by capture name in the hand-off's Review round section, or in your report of the round while there is no hand-off."
)

// docLabels names a doc by its role in a feedback file's bullet, docWords in its notes.
var (
	docLabels = map[string]string{jira.DocPlan: "Plan", jira.DocBrief: "Brief", jira.DocQA: "QA report", jira.DocHandoff: "Hand-off", jira.DocResearch: "Research"}
	docWords  = map[string]string{jira.DocPlan: "The plan", jira.DocBrief: "The brief", jira.DocQA: "The QA report", jira.DocHandoff: "The hand-off", jira.DocResearch: "The research"}
)

var errDocTooLarge = fmt.Errorf("a doc of more than %d MiB", jira.MaxPlanDoc>>20)

// reviewDoc is the doc a comment is on and what it keeps of its passage beside the comment's lines
// and anchor. It is a value, which review.clone copies with the comment.
type reviewDoc struct {
	Key     string `json:"key"`               // the ticket's
	Name    string `json:"name"`              // the doc's file name, <KEY>-….md
	Role    string `json:"role"`              // DocPlan, DocBrief, DocQA or DocHandoff (DocRole)
	Run     int    `json:"run,omitempty"`     // a QA report's, N of <KEY>-qa-<N>.md
	Path    string `json:"path"`              // where its name was found last (FindTicketDoc)
	Heading string `json:"heading,omitempty"` // the headings the passage sits under (docHeading)
	Quote   string `json:"quote,omitempty"`   // the words the reviewer selected, as the page showed them
	Gone    string `json:"gone,omitempty"`    // why it is outdated: passageChanged, docMissing or reportSuperseded
}

// docRequest is the doc of a request making a comment on one: the ticket's key, its file name, the
// words the reviewer selected, and the headings the page shows the passage under, kept only for a
// passage the doc no longer has.
type docRequest struct {
	Key     string `json:"key"`
	Name    string `json:"name"`
	Quote   string `json:"quote"`
	Heading string `json:"heading"`
}

func (c ReviewComment) IsDoc() bool   { return c.Kind == commentDoc }
func (c ReviewComment) isLines() bool { return c.Kind == "" }

// onPlan reports whether a doc is one a round of the plan covers, a plan, its research or an nt- item's brief,
// rather than a QA report or the hand-off.
func (d reviewDoc) onPlan() bool {
	return d.Role == jira.DocPlan || d.Role == jira.DocBrief || d.Role == jira.DocResearch
}

// sameDoc reports whether two versions of a comment's doc were found the same: at the same path,
// under the same headings, and outdated for the same reason.
func (d reviewDoc) sameDoc(o reviewDoc) bool {
	return d.Path == o.Path && d.Heading == o.Heading && d.Gone == o.Gone
}

// docRank ranks a doc's role as a feedback file's sections list them: plans, the brief, the QA
// reports, the hand-off.
func docRank(role string) int {
	switch role {
	case jira.DocPlan:
		return 0
	case jira.DocBrief:
		return 1
	case jira.DocQA:
		return 2
	case jira.DocHandoff:
		return 3
	}
	return 4
}

// docOrder orders comments on docs by their doc's role, then its run, then its name: QA 1, QA 2, …,
// then the hand-off.
func docOrder(a, b reviewDoc) int {
	return cmp.Or(cmp.Compare(docRank(a.Role), docRank(b.Role)), cmp.Compare(a.Run, b.Run), strings.Compare(a.Name, b.Name))
}

// ---- making

// createDoc adds a comment on lines of a ticket's doc, checked in the order reviews.go's routes give
// (docOf, docAnchor), its passage taken where the doc has it now (docLocate): a passage the doc no
// longer has, the agent having rewritten it since the page read it, is kept all the same, on the text
// as the reviewer read it, outdated, under the headings the page showed it under.
func (rv *Reviews) createDoc(w http.ResponseWriter, req ReviewRequest, ws string) {
	d, lines, code, err := rv.docOf(ws, req.Doc)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	var start, end int
	if req.Start == nil || req.End == nil {
		err = errors.New("start and end are required")
	} else {
		start, end = *req.Start, *req.End
		err = commentLines(start, end)
	}
	var body, heading, anchor string
	if err == nil {
		body, err = commentBody(deref(req.Body))
	}
	if err == nil {
		d.Quote, err = docText1k(req.Doc.Quote, "selected words", reviewMaxQuote)
	}
	if err == nil {
		heading, err = docText1k(req.Doc.Heading, "headings", reviewMaxHeading)
	}
	if err == nil {
		anchor, end, err = docAnchor(lines, d.Name, start, end, req.Anchor)
	}
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	c := ReviewComment{Kind: commentDoc, Start: start, End: end, Anchor: anchor, Doc: d, Body: body, Author: req.Author, Status: ReviewDraft}
	if at, to, text, found := docLocate(lines, start, anchor, ""); found {
		c.Start, c.End, c.Anchor, c.Doc.Heading = at, to, text, docHeading(lines, at)
	} else {
		c.Doc.Heading, c.Doc.Gone, c.Status = heading, passageChanged, ReviewOutdated
	}
	now := rv.stamp()
	c.Created, c.Updated = now, now
	rv.add(w, ws, req.draftFields.newDraft(c))
}

// docOf checks the doc a request's comment is on, in ws's review: the workspace a ticket's, its key
// the ticket's, its name one of the ticket's plans, an nt- item's brief, a QA report or the hand-off
// (DocRole: never a feedback or approval file, Workbench's own), found where FindTicketDoc finds it
// and read as the routes serve it (docText). It answers the doc, its lines, and the status code of its
// error.
func (rv *Reviews) docOf(ws string, in *docRequest) (reviewDoc, []string, int, error) {
	t, ticket, code, err := rv.TicketOf(ws)
	switch {
	case err != nil:
		return reviewDoc{}, nil, code, err
	case !ticket:
		return reviewDoc{}, nil, http.StatusBadRequest, fmt.Errorf("comments on documents go in a ticket's workspace: %s is none", ws)
	case in == nil:
		return reviewDoc{}, nil, http.StatusBadRequest, errors.New("a comment on a document names it: doc {key, name}")
	case !spaces.ArtifactKey(in.Key):
		return reviewDoc{}, nil, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", in.Key)
	case in.Key != t.Key:
		return reviewDoc{}, nil, http.StatusBadRequest, fmt.Errorf("%s's documents cannot be commented on in %s's review", in.Key, t.Key)
	}
	cfg := rv.S.Cfg
	role, run := "", 0
	if len(in.Name) <= reviewMaxDocName && utf8.ValidString(in.Name) && !textx.HasControlChar(in.Name) && !strings.Contains(in.Name, "/") {
		role, run = jira.DocRole(in.Name, in.Key, keys.LongerKeys(in.Key, cfg.EffectiveDocsDir(), cfg.EffectiveTicketsDir(), cfg.EffectiveSpacesDir()))
	}
	if role != jira.DocPlan && role != jira.DocBrief && role != jira.DocQA && role != jira.DocHandoff && role != jira.DocResearch {
		return reviewDoc{}, nil, http.StatusBadRequest, fmt.Errorf("%s is none of %s's research, plans, QA reports or hand-off", in.Name, in.Key)
	}
	path := spaces.FindTicketDoc(cfg, in.Key, in.Name)
	if path == "" {
		return reviewDoc{}, nil, http.StatusNotFound, fmt.Errorf("%s has no document %s", in.Key, in.Name)
	}
	lines, err := docText(path)
	switch {
	case errors.Is(err, errDocTooLarge):
		return reviewDoc{}, nil, http.StatusBadRequest, fmt.Errorf("%s is larger than %d MiB, more than Workbench reads to comment on", in.Name, jira.MaxPlanDoc>>20)
	case err != nil:
		return reviewDoc{}, nil, http.StatusInternalServerError, err
	}
	d := reviewDoc{Key: in.Key, Name: in.Name, Role: role, Path: path}
	if role == jira.DocQA {
		d.Run = run
	}
	return d, lines, 0, nil
}

// docText reads a doc's lines as the routes serve it: a regular file of at most MaxPlanDoc, its bytes
// that are no UTF-8 replaced, split as textLines splits a file, so that its lines are the page's.
func docText(path string) ([]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	fi, err := f.Stat()
	switch {
	case err != nil:
		return nil, err
	case !fi.Mode().IsRegular():
		return nil, errors.New("not a regular file")
	case fi.Size() > jira.MaxPlanDoc:
		return nil, errDocTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(f, jira.MaxPlanDoc+1))
	switch {
	case err != nil:
		return nil, err
	case len(data) > jira.MaxPlanDoc: // it grew past the cap since its stat
		return nil, errDocTooLarge
	}
	return textLines(strings.ToValidUTF8(string(data), "�")), nil
}

// docText1k checks the words a reviewer selected, or the headings the page shows a passage under:
// text, its white space collapsed, of at most max bytes.
func docText1k(s, what string, max int) (string, error) {
	s = strings.Join(strings.FieldsFunc(s, docSpace), " ")
	if len(s) > max || !utf8.ValidString(s) || strings.ContainsFunc(s, unicode.IsControl) {
		return "", fmt.Errorf("the %s must be text of at most %d bytes", what, max)
	}
	return s, nil
}

// docAnchor is the anchor of a comment on lines start-end of a doc whose lines are lines now: the
// text sent, as many of its whole lines as fit reviewMaxAnchor, else the doc's on those lines, which
// it must have (a passage sent is looked for where it went, the doc's bounds no matter). end follows
// the anchor's lines.
func docAnchor(lines []string, name string, start, end int, sent *string) (string, int, error) {
	text := deref(sent)
	if text == "" {
		n := len(lines)
		if n > 0 && lines[n-1] == "" {
			n-- // the line end of the last line starts none
		}
		if end > n {
			return "", 0, fmt.Errorf("bad lines %d-%d: %s has %d", start, end, name, n)
		}
		text = strings.Join(lines[start-1:end], "\n")
	}
	anchor, ok := clipAnchor(text)
	if !ok {
		return "", 0, fmt.Errorf("line %d is longer than %d bytes", start, reviewMaxAnchor)
	}
	return anchor, start + len(anchorLines(anchor)) - 1, nil
}

// ---- finding a passage again

var (
	// atxHeading is a Markdown heading of #s, its text in the second group; setext headings are not
	// named, a ticket's docs having none.
	atxHeading = regexp.MustCompile(`^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$`)
	// tableDelim is a table's delimiter row, under its head row.
	tableDelim = regexp.MustCompile(`^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$`)
	// rowIDRe is a criterion's or a finding's ID at the start of its cell, as the Artifacts tab reads
	// one (artifactsutil.js's CRITERION_ID).
	rowIDRe = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*`)
	// lineLead is what a revision changes in front of a line's words: its indent, quote marks, a list
	// marker and a task box, white space being JavaScript's \s (docSpace).
	lineLead = regexp.MustCompile(`^` + docSpaceClass + `*(?:>` + docSpaceClass + `*)*(?:(?:[-*+]|\d{1,9}[.)])` + docSpaceClass +
		`+)?(?:\[[ xX]\]` + docSpaceClass + `+)?`)
)

// docSpaceClass is JavaScript's \s as a character class, for the page's port of docLocate
// (web/doccommentsutil.js) to find what this finds.
const docSpaceClass = `[\t\n\v\f\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]`

// docSpace reports whether r is white space as JavaScript's \s and trim have it: unicode.IsSpace but
// NEL, and the byte order mark.
func docSpace(r rune) bool { return r == 0xfeff || r != 0x85 && unicode.IsSpace(r) }

func docTrim(s string) string { return strings.TrimFunc(s, docSpace) }

// normLine is a line without what a revision changes around its words (lineLead), its white space
// collapsed to single spaces.
func normLine(l string) string {
	return strings.Join(strings.FieldsFunc(l[len(lineLead.FindString(l)):], docSpace), " ")
}

// normWords are the words of a line normLine gave, n: split at its spaces, none for an empty one.
func normWords(n string) []string {
	if n == "" {
		return nil
	}
	return strings.Split(n, " ")
}

// midLineWords is the fewest normLine words an anchor needs for docLocate to find it re-wrapped
// starting or ending inside a line. Fewer, as a "TBD" or a "- None.", are words any paragraph may
// hold, so such a passage taken out is outdated rather than found inside another paragraph.
const midLineWords = 3

// docLocate finds a comment's passage, the anchor's k lines last at line start (1-based) under
// heading, in a doc's lines now. Four passes look for it in turn, each in the whole doc: k lines equal
// to the anchor's (exact, as locate), equal but for the white space around each (trimmed), equal as
// normLine has them (normalized: an item renumbered, a task ticked, a quote mark added), and the
// anchor's normLine words in a row in a run of lines whose normLine words are not empty, from a word
// to a word, however the lines wrap them (re-wrapped: a paragraph re-flowed, the passage a line or two
// of it), the place being the lines its first and last words are on; an anchor of fewer than
// midLineWords words from a line's first word to a line's last. Of the places a pass matches it
// takes the nearest within reviewReach lines of start whose heading is heading (down before up, as
// locate), else the only one under heading, else the nearest within reach, else the only one in the
// doc; a pass whose places are several, all beyond reach and none alone under heading, decides nothing
// and the next one runs. An empty heading prefers nothing. It answers the place's lines and their
// text; ok is false when no pass decides.
func docLocate(lines []string, start int, anchor, heading string) (at, end int, text string, ok bool) {
	want := anchorLines(anchor)
	k := len(want)
	var norms, heads []string // the doc's lines normalized and their headings, made once needed
	var words [][]string      // the words of each line normalized, made once needed
	norm := func(i int) string {
		if norms == nil {
			norms = make([]string, len(lines))
			for j, l := range lines {
				norms[j] = normLine(l)
			}
		}
		return norms[i]
	}
	wordsOf := func(i int) []string {
		if words == nil {
			words = make([][]string, len(lines))
			for j := range lines {
				words[j] = normWords(norm(j))
			}
		}
		return words[i]
	}
	rows := func(same func(i int, w string) bool) func(s int) int {
		return func(s int) int {
			if s+k-1 > len(lines) {
				return 0
			}
			for i, w := range want {
				if !same(s-1+i, w) {
					return 0
				}
			}
			return s + k - 1
		}
	}
	var wantWords []string
	for _, w := range want {
		wantWords = append(wantWords, normWords(normLine(w))...)
	}
	whole := len(wantWords) < midLineWords // the anchor's words re-wrapped are whole lines
	// from is the line the anchor's words end on when they are in a row from word j of line s on, as
	// its last word when whole, 0 when they are not
	from := func(s, j int) int {
		n := 0
		for t, ws := s, wordsOf(s - 1)[j:]; ; t, ws = t+1, wordsOf(t) {
			for i, w := range ws {
				if w != wantWords[n] {
					return 0
				}
				if n++; n == len(wantWords) {
					if whole && i < len(ws)-1 {
						return 0
					}
					return t
				}
			}
			if t == len(lines) || len(wordsOf(t)) == 0 {
				return 0
			}
		}
	}
	rewrapped := func(s int) int {
		if len(wantWords) == 0 {
			return 0
		}
		for j := range wordsOf(s - 1) {
			if j > 0 && whole {
				break
			}
			if e := from(s, j); e > 0 {
				return e
			}
		}
		return 0
	}
	passes := []func(s int) int{
		rows(func(i int, w string) bool { return lines[i] == w }),
		rows(func(i int, w string) bool { return docTrim(lines[i]) == docTrim(w) }),
		rows(func(i int, w string) bool { return norm(i) == normLine(w) }),
		rewrapped,
	}
	type place struct{ at, end int }
	nearest := func(places []place) (place, bool) {
		var best place
		found := false
		for _, p := range places {
			d := abs(p.at - start)
			if d <= reviewReach && (!found || d < abs(best.at-start) || d == abs(best.at-start) && p.at > best.at) {
				best, found = p, true
			}
		}
		return best, found
	}
	for _, pass := range passes {
		var places []place
		for s := 1; s <= len(lines); s++ {
			if e := pass(s); e > 0 {
				places = append(places, place{s, e})
			}
		}
		var under []place
		if heading != "" && len(places) > 0 {
			if heads == nil {
				heads = headingsAt(lines)
			}
			for _, p := range places {
				if heads[p.at-1] == heading {
					under = append(under, p)
				}
			}
		}
		p, found := nearest(under)
		switch {
		case found:
		case len(under) == 1:
			p, found = under[0], true
		default:
			if p, found = nearest(places); !found && len(places) == 1 {
				p, found = places[0], true
			}
		}
		if found {
			return p.at, p.end, strings.Join(lines[p.at-1:p.end], "\n"), true
		}
	}
	return 0, 0, "", false
}

func abs(n int) int { return max(n, -n) }

// docHeading is the path of the headings line start (1-based) of a doc sits under: the ATX headings
// above it, the line itself included, outside fenced code (opened and closed as DemoteHeadings has
// them), each ending the deeper or equal ones before it, the doc's # title left out and empty ones
// unnamed, joined by " › "; then, for a body row of a table whose head has an ID column, the row's ID,
// as "Criteria › R-04". It is cut at reviewMaxHeading bytes on a character.
func docHeading(lines []string, start int) string {
	if start < 1 || start > len(lines) {
		return ""
	}
	return headingsAt(lines[:start])[start-1]
}

// headingsAt is docHeading of every line of a doc at once.
func headingsAt(lines []string) []string {
	type head struct {
		level int
		text  string
	}
	var stack []head
	fence := ""
	// up is the delimiter row of the table a line would be a body row of, -1 for none: the first one
	// above it past rows holding a |, as a walk up from the line finds it.
	up := make([]int, len(lines))
	out := make([]string, len(lines))
	for i, line := range lines {
		up[i] = -1
		if i >= 2 {
			switch l := lines[i-1]; {
			case docTrim(l) == "" || !strings.Contains(l, "|"):
			case tableDelim.MatchString(l) && strings.Contains(l, "-"):
				up[i] = i - 1
			default:
				up[i] = up[i-1]
			}
		}
		if m := textx.FenceLine.FindStringSubmatch(line); m != nil {
			switch {
			case fence == "":
				fence = m[1]
			case m[1][0] == fence[0] && len(m[1]) >= len(fence) && docTrim(line[len(m[0]):]) == "":
				fence = ""
			}
		} else if m := atxHeading.FindStringSubmatch(line); m != nil && fence == "" {
			level := len(m[1])
			for len(stack) > 0 && stack[len(stack)-1].level >= level {
				stack = stack[:len(stack)-1]
			}
			stack = append(stack, head{level, strings.Join(strings.FieldsFunc(m[2], docSpace), " ")})
		}
		var path []string
		for _, h := range stack {
			if h.level > 1 && h.text != "" {
				path = append(path, h.text)
			}
		}
		if fence == "" {
			if id := rowID(lines, i, up[i]); id != "" {
				path = append(path, id)
			}
		}
		p := strings.Join(path, headingSep)
		if len(p) > reviewMaxHeading {
			p = strings.ToValidUTF8(p[:reviewMaxHeading], "")
		}
		out[i] = p
	}
	return out
}

// rowID is the ID of line i (0-based) of a doc as a body row of the table whose delimiter row is line
// delim: its cell in the column the table's head names ID (emphasis and code marks aside, any case),
// its leading marks dropped, as an ID starts it; "" for a line no such row.
func rowID(lines []string, i, delim int) string {
	if delim < 1 || !strings.Contains(lines[i], "|") {
		return ""
	}
	head, row := splitRow(lines[delim-1]), splitRow(lines[i])
	for k, h := range head {
		if strings.EqualFold(plainCell(h), "id") && k < len(row) {
			return rowIDRe.FindString(strings.TrimLeft(row[k], "*_`"))
		}
	}
	return ""
}

// splitRow is a table row's cells, trimmed, an escaped \| none's end.
func splitRow(line string) []string {
	s := strings.TrimPrefix(docTrim(line), "|")
	if strings.HasSuffix(s, "|") && !strings.HasSuffix(s, `\|`) {
		s = strings.TrimSuffix(s, "|")
	}
	var cells []string
	from := 0
	for k := 0; k < len(s); k++ {
		if s[k] == '|' && (k == 0 || s[k-1] != '\\') {
			cells = append(cells, docTrim(s[from:k]))
			from = k + 1
		}
	}
	return append(cells, docTrim(s[from:]))
}

// plainCell is a cell's text without the emphasis and code marks around it.
func plainCell(c string) string { return docTrim(strings.Trim(docTrim(c), "*_`")) }

// ---- outdated

// docRead is a comment's doc as reanchor read it: where its name was found ("" in neither folder),
// its lines, and whether they could be read.
type docRead struct {
	path  string
	lines []string
	ok    bool
}

// readDoc reads the doc of a comment where its name finds it now (FindTicketDoc), as createDoc reads
// one (docText).
func readDoc(cfg *configpkg.Config, d reviewDoc) docRead {
	r := docRead{path: spaces.FindTicketDoc(cfg, d.Key, d.Name), ok: true}
	if r.path != "" {
		var err error
		r.lines, err = docText(r.path)
		r.ok = err == nil
	}
	return r
}

// docNow is a comment on a doc as its doc stands now, read outside rv.mu: d the doc its name finds
// (readDoc), reports its ticket's QA reports (for a comment on one) and delivered when the round that
// sent it reached the agent, zero until then. It is outdated while its doc is in neither folder
// (missing); sent on a QA report with a round that reached the agent, once a later run's report was
// written after that (superseded: a draft never is, as one comments on an older report on purpose);
// else found again where its doc has its passage now (docLocate), taking the lines and text there and
// their headings, or outdated while it is nowhere (changed), its lines, text and headings those the
// reviewer read; and open again once it is back. ok is false while its doc cannot be read (too large,
// no regular file), the comment left as it is.
func docNow(c ReviewComment, d docRead, reports []qaReport, delivered time.Time) (ReviewComment, bool) {
	n := c
	switch {
	case d.path == "":
		n.Doc.Gone = docMissing
	case !d.ok:
		return c, false
	case c.Doc.Role == jira.DocQA && c.Round > 0 && !delivered.IsZero() && supersedes(reports, c.Doc.Run, delivered):
		n.Doc.Path, n.Doc.Gone = d.path, reportSuperseded
	default:
		n.Doc.Path, n.Doc.Gone = d.path, passageChanged
		if at, end, text, found := docLocate(d.lines, c.Start, c.Anchor, c.Doc.Heading); found {
			n.Start, n.End, n.Anchor, n.Doc.Heading, n.Doc.Gone = at, end, text, docHeading(d.lines, at), ""
		}
	}
	switch {
	case n.Doc.Gone != "":
		n.Status = ReviewOutdated
	case c.Status == ReviewOutdated:
		n.Status = c.reopened()
	}
	return n, true
}

// qaReport is a QA run's report among a ticket's docs: its run, and when it was written last.
type qaReport struct {
	run      int
	modified time.Time
}

// qaReports lists key's QA reports in its docs folders, <KEY>-qa-<N>.md, a name of both folders the
// space's (DocEntries), those of the longer keys left out (DocRole).
func qaReports(cfg *configpkg.Config, key string) []qaReport {
	longer := keys.LongerKeys(key, cfg.EffectiveDocsDir(), cfg.EffectiveTicketsDir(), cfg.EffectiveSpacesDir())
	var out []qaReport
	for _, e := range spaces.DocEntries(spaces.TicketDocDirs(cfg, key)) {
		if role, run := jira.DocRole(e.Name(), key, longer); role == jira.DocQA {
			if fi, err := e.Info(); err == nil {
				out = append(out, qaReport{run, fi.ModTime()})
			}
		}
	}
	return out
}

// latestQARun is the highest run of reports, 0 with none.
func latestQARun(reports []qaReport) int {
	n := 0
	for _, r := range reports {
		n = max(n, r.run)
	}
	return n
}

// supersedes reports whether a run later than run has a report written after delivered.
func supersedes(reports []qaReport, run int, delivered time.Time) bool {
	return slices.ContainsFunc(reports, func(r qaReport) bool { return r.run > run && r.modified.After(delivered) })
}

// ---- the feedback file and the prompt

// feedbackDocComment is a comment on a doc as a feedback file lists it: its doc's name and lines, the
// headings the passage sits under, since when it is open, the latest QA run for one on an older report
// and why it is outdated when any needs saying, the doc's path and the words the reviewer selected,
// the passage, and the comment.
func feedbackDocComment(c ReviewComment, round, latestQA int) []string {
	d := c.Doc
	notes := authorNote(c)
	if d.Heading != "" {
		notes = append(notes, "Under "+d.Heading+".")
	}
	if c.Round > 0 && c.Round < round {
		notes = append(notes, fmt.Sprintf("Still open from round %d.", c.Round))
	}
	switch {
	case d.Gone == reportSuperseded && latestQA > d.Run:
		notes = append(notes, fmt.Sprintf("QA %d ran after this comment was sent.", latestQA))
	case d.Role == jira.DocQA && d.Gone != reportSuperseded && latestQA > d.Run:
		notes = append(notes, fmt.Sprintf("QA %d is the latest run.", latestQA))
	}
	switch d.Gone {
	case passageChanged:
		notes = append(notes, docWords[d.Role]+" changed after this comment.")
	case docMissing:
		notes = append(notes, docWords[d.Role]+" is gone.")
	}
	head := []string{fmt.Sprintf("### %s:%d-%d", d.Name, c.Start, c.End)}
	if len(notes) > 0 {
		head = append(head, "_"+strings.Join(notes, " ")+"_")
	}
	head = append(head, "- "+cmp.Or(docLabels[d.Role], "Document")+": "+codeSpan(d.Path))
	if d.Quote != "" {
		head = append(head, "- Selected: "+codeSpan(d.Quote))
	}
	return []string{strings.Join(head, "\n"), writes.CodeFence(c.Anchor, "markdown"), textx.DemoteHeadings(c.Body)}
}

// carriesOf words what a round of everything carries, for its prompt, from the comments it sends and
// lists outdated: in the feedback file's order, the plan (the plans for two or more), the brief, code,
// the screenshots and videos, each QA run commented on and the hand-off. A round holding comments of
// one kind on no doc carries "", its prompt the one such a round always had.
func carriesOf(comments []ReviewComment) string {
	plans, runs := map[string]bool{}, map[int]bool{}
	var brief, code, media, handoff bool
	for _, c := range comments {
		switch {
		case c.IsMedia():
			media = true
		case c.isLines():
			code = true
		case c.Doc.Role == jira.DocPlan:
			plans[c.Doc.Name] = true
		case c.Doc.Role == jira.DocBrief:
			brief = true
		case c.Doc.Role == jira.DocQA:
			runs[c.Doc.Run] = true
		default:
			handoff = true
		}
	}
	if len(plans) == 0 && !brief && len(runs) == 0 && !handoff && !(code && media) {
		return ""
	}
	var words []string
	switch len(plans) {
	case 0:
	case 1:
		words = append(words, planCoverage)
	default:
		words = append(words, "the plans")
	}
	if brief {
		words = append(words, "the brief")
	}
	if code {
		words = append(words, "code")
	}
	if media {
		words = append(words, mediaCoverage)
	}
	for _, run := range slices.Sorted(maps.Keys(runs)) {
		words = append(words, fmt.Sprintf("QA %d", run))
	}
	if handoff {
		words = append(words, "the hand-off")
	}
	return textx.AndList(words)
}
