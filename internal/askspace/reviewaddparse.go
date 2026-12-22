//go:build darwin || linux

package askspace

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// A Slack thread the review board's background add read (reviewadd.go) becomes cards here, as a
// message pasted on the board does in the page: reviewboardutil.pastesOf and ntKeyOf, ported. The
// fixture testdata/reviewpastes.json holds both to the same answers.

var (
	// addPRLinkRe is a pull request's link on GitHub, with or without https://, never another host's
	// path that ends in github.com (pasteOf's PR_LINK: Go's regexp has no look-behind, so the character
	// before it is matched, and kept out of the link).
	addPRLinkRe = regexp.MustCompile(`(?i)(?:^|[^\w./-])(?:https?://)?(?:www\.)?github\.com/([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/pull/(\d+)`)
	// addLinkRe is any link pasteOf leaves out of the words it reads a key and a title from (LINK).
	addLinkRe = regexp.MustCompile(`(?i)<?(?:https?://|(?:^|[^\w./-])(?:www\.)?github\.com/)[^\s>|]+>?`)
	// addSlackLinkRe is Slack's <link|words>, its words kept.
	addSlackLinkRe = regexp.MustCompile(`<[^<>|]*\|([^<>]*)>`)
	addKeyRe       = regexp.MustCompile(`\b[A-Z][A-Z0-9]+-\d+\b`)
	addEmojiRe     = regexp.MustCompile(`(?i):[a-z0-9_+-]+:`)
	addMarksRe     = regexp.MustCompile("[*_~`]")
	addLeadTrimRe  = regexp.MustCompile(`^[\s\[\]():•·\-–—>|]+`)
	addTailTrimRe  = regexp.MustCompile(`[\s\[\]:|]+$`)
	addSpacesRe    = regexp.MustCompile(`\s+`)
	// addLeadRe is what may come before a section's key at the start of its line (LEAD), addHeadKeyRe
	// the key (HEAD_KEY).
	addLeadRe    = regexp.MustCompile("(?i)^(?::[a-z0-9_+-]+:|[\\s\\[\\]():•·*_~`>|\\-–—])*")
	addHeadKeyRe = regexp.MustCompile(`^[A-Z][A-Z0-9]+-\d+\b`)
	addSlugRe    = regexp.MustCompile(`[^a-z0-9]+`)
	addDigitsRe  = regexp.MustCompile(`^[0-9-]+$`)
)

// addGroup is a card of a message: its ticket's key ("" for none), its title, and its PRs' links.
type addGroup struct {
	Key   string   `json:"key"`
	Title string   `json:"title"`
	URLs  []string `json:"urls"`
}

// addNormURL is a link as the board compares links: trimmed, no trailing slash, in lower case.
func addNormURL(u string) string {
	return strings.ToLower(strings.TrimRight(strings.TrimSpace(u), "/"))
}

// addPasteOf reads one section of a message, as pasteOf does: nil when it links no PR.
func addPasteOf(s string) *addGroup {
	var urls []string
	for _, m := range addPRLinkRe.FindAllStringSubmatch(s, -1) {
		u := "https://github.com/" + m[1] + "/" + m[2] + "/pull/" + m[3]
		if !slices.ContainsFunc(urls, func(x string) bool { return addNormURL(x) == addNormURL(u) }) {
			urls = append(urls, u)
		}
	}
	if len(urls) == 0 {
		return nil
	}
	bare := addLinkRe.ReplaceAllStringFunc(addSlackLinkRe.ReplaceAllString(s, " $1 "), addLinkSpace)
	key := addKeyRe.FindString(bare)
	head := ""
	for line := range strings.SplitSeq(s, "\n") {
		line = strings.TrimSuffix(line, "\r")
		if strings.TrimSpace(line) != "" && !addLinkRe.MatchString(line) {
			head = line
			break
		}
	}
	title := head
	if key != "" {
		title = strings.Replace(title, key, " ", 1)
	}
	title = addMarksRe.ReplaceAllString(addEmojiRe.ReplaceAllString(title, " "), "")
	title = addTailTrimRe.ReplaceAllString(addLeadTrimRe.ReplaceAllString(title, ""), "")
	title = strings.TrimSpace(addSpacesRe.ReplaceAllString(title, " "))
	return &addGroup{Key: key, Title: title, URLs: urls}
}

// addLinkSpace is a link left out of the words: a space, the character a match took before it kept.
func addLinkSpace(m string) string {
	if m != "" && m[0] != '<' && !strings.HasPrefix(strings.ToLower(m), "http") && !strings.HasPrefix(strings.ToLower(m), "github.com") && !strings.HasPrefix(strings.ToLower(m), "www.") {
		return m[:1] + " "
	}
	return " "
}

// addHeadKey is the key a line starts a section with, "" for none.
func addHeadKey(line string) string {
	return addHeadKeyRe.FindString(addLeadRe.ReplaceAllString(line, ""))
}

// addPastesOf reads a message announcing the PRs of one ticket or several, as pastesOf does: a
// section per line that starts with a key, those of one key joined, a PR linked twice kept in the
// first; none when the message links no PR.
func addPastesOf(text string) []addGroup {
	parts := [][]string{{}}
	for line := range strings.SplitSeq(text, "\n") {
		line = strings.TrimSuffix(line, "\r")
		last := parts[len(parts)-1]
		if addHeadKey(line) != "" && slices.ContainsFunc(last, func(l string) bool { return strings.TrimSpace(l) != "" }) {
			parts = append(parts, []string{})
		}
		parts[len(parts)-1] = append(parts[len(parts)-1], line)
	}
	out := []addGroup{}
	seen := map[string]bool{}
	for _, lines := range parts {
		p := addPasteOf(strings.Join(lines, "\n"))
		if p == nil {
			continue
		}
		urls := slices.DeleteFunc(p.URLs, func(x string) bool { return seen[addNormURL(x)] })
		for _, x := range urls {
			seen[addNormURL(x)] = true
		}
		if len(urls) == 0 {
			continue
		}
		if i := slices.IndexFunc(out, func(g addGroup) bool { return p.Key != "" && g.Key == p.Key }); i >= 0 {
			out[i].URLs = append(out[i].URLs, urls...)
			if out[i].Title == "" {
				out[i].Title = p.Title
			}
			continue
		}
		out = append(out, addGroup{Key: p.Key, Title: p.Title, URLs: urls})
	}
	return out
}

// addNTKey is the no-ticket key of a card of no ticket, as ntKeyOf words it: nt- and its title's
// words (its key's without one), else its first PR's repo and number; never nt- and digits alone.
func addNTKey(g addGroup) string {
	slug := func(v string) string { return strings.Trim(addSlugRe.ReplaceAllString(strings.ToLower(v), "-"), "-") }
	cut := func(v string) string {
		if len(v) > 40 {
			v = v[:40]
		}
		return strings.TrimRight(v, "-")
	}
	name := g.Title
	if name == "" {
		name = g.Key
	}
	if words := cut(slug(name)); words != "" && !addDigitsRe.MatchString(words) {
		return "nt-" + words
	}
	repo, number := "", ""
	if len(g.URLs) > 0 {
		if m := addPRLinkRe.FindStringSubmatch(g.URLs[0]); m != nil {
			repo, number = m[2], m[3]
		}
	}
	if s := cut(slug(repo + "-" + number)); s != "" {
		return "nt-review-" + s
	}
	return "nt-review-prs"
}

// addPRName is a pull request's short name, repo#N, of its link.
func addPRName(u string) string {
	if m := addPRLinkRe.FindStringSubmatch(u); m != nil {
		n, _ := strconv.Atoi(m[3])
		return m[2] + "#" + strconv.Itoa(n)
	}
	return u
}
