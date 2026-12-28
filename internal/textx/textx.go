package textx

import (
	"cmp"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// AndList joins words as a sentence lists them: "a", "a and b", "a, b and c".
func AndList(words []string) string {
	if len(words) < 2 {
		return strings.Join(words, "")
	}
	return strings.Join(words[:len(words)-1], ", ") + " and " + words[len(words)-1]
}

// BoolValue reads a flag sent as a JSON boolean or a form value; absent means false.
func BoolValue(v url.Values, name string) (bool, error) {
	s := v.Get(name)
	if s == "" {
		return false, nil
	}
	b, err := strconv.ParseBool(s)
	if err != nil {
		return false, fmt.Errorf("bad %s %q", name, s)
	}
	return b, nil
}

// ClipBytes is s without NULs, cut at n bytes on a character boundary, and whether it was cut.
func ClipBytes(s string, n int) (string, bool) {
	s = strings.ToValidUTF8(strings.ReplaceAll(s, "\x00", ""), "")
	if len(s) <= n {
		return s, false
	}
	return strings.ToValidUTF8(s[:n], ""), true
}

func CountNoun(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	return fmt.Sprintf("%d %ss", n, noun)
}

// Counted is "1 file", "3 files".
func Counted(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return strconv.Itoa(n) + " " + word + "s"
}

// DemoteHeadings makes the level 1 and 2 headings of Markdown text level 3, outside code fences, so
// that none of it reads as a section of the brief.
func DemoteHeadings(s string) string {
	lines := strings.Split(s, "\n")
	fence := ""
	for i, line := range lines {
		if m := FenceLine.FindStringSubmatch(line); m != nil {
			switch {
			case fence == "":
				fence = m[1]
			case m[1][0] == fence[0] && len(m[1]) >= len(fence) && strings.TrimSpace(line[len(m[0]):]) == "":
				fence = ""
			}
			continue
		}
		if fence == "" {
			lines[i] = shallowHeading.ReplaceAllString(line, "${1}###${2}")
		}
	}
	return strings.Join(lines, "\n")
}

func digitsEnd(s string, i int) int {
	for i < len(s) && isDigit(s[i]) {
		i++
	}
	return i
}

func EnvValue(env []string, key string) string {
	for _, kv := range env {
		if v, ok := strings.CutPrefix(kv, key+"="); ok {
			return v
		}
	}
	return ""
}

func HasControlChar(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return r < 0x20 || r == 0x7f })
}

// HeadLine is the first non-empty line of s.
func HeadLine(s string) string {
	for line := range strings.SplitSeq(s, "\n") {
		if line = strings.TrimSpace(line); line != "" {
			return line
		}
	}
	return ""
}

func isDigit(c byte) bool { return '0' <= c && c <= '9' }

// NaturalCompare orders names as people count: runs of digits by their number (G2 before G10), the
// rest by its bytes, and names equal so far by their bytes.
func NaturalCompare(a, b string) int {
	for i, j := 0, 0; i < len(a) && j < len(b); {
		da, db := isDigit(a[i]), isDigit(b[j])
		if da && db {
			ei, ej := digitsEnd(a, i), digitsEnd(b, j)
			na, nb := strings.TrimLeft(a[i:ei], "0"), strings.TrimLeft(b[j:ej], "0")
			if c := cmp.Or(cmp.Compare(len(na), len(nb)), strings.Compare(na, nb)); c != 0 {
				return c
			}
			i, j = ei, ej
			continue
		}
		if a[i] != b[j] {
			return cmp.Compare(a[i], b[j])
		}
		i, j = i+1, j+1
	}
	return cmp.Or(cmp.Compare(len(a), len(b)), strings.Compare(a, b))
}

// NewUUID returns a random (version 4) UUID.
func NewUUID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func OrEmpty[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	return s
}

func Plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

func RandomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func Slugify(s string) string {
	s = strings.Trim(NonSlug.ReplaceAllString(strings.ToLower(s), "-"), "-")
	if s == "" {
		s = "project"
	}
	return s
}

// TextSnippet trims s and cuts it to SnippetLen runes.
func TextSnippet(s string) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= SnippetLen {
		return s
	}
	return string([]rune(s)[:SnippetLen]) + "…"
}

// WordSnippet trims s and cuts it to at most n runes, its "…" counted, after the last whole word
// that fits: a word is cut only when the first one alone is longer than that. A snippet TextSnippet
// cut (n runes and its "…") is cut back to a whole word the same way.
func WordSnippet(s string, n int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	head := string(r[:n])
	if i := strings.LastIndexAny(head, " \n\t"); i > 0 {
		if cut := strings.TrimRight(head[:i], " \n\t,;:"); cut != "" {
			return cut + "…"
		}
	}
	return string(r[:n-1]) + "…"
}

// TextBody trims s and keeps it whole up to BodyLen runes; a longer one is cut after its last whole
// line or word that fits, never mid-word.
func TextBody(s string) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= BodyLen {
		return s
	}
	cut := string([]rune(s)[:BodyLen])
	if i := strings.LastIndexAny(cut, " \n\t"); i > len(cut)/2 {
		cut = cut[:i]
	}
	return strings.TrimRight(cut, " \n\t,;:") + "…"
}

// UpperFirst is s with its first letter in upper case.
func UpperFirst(s string) string {
	for _, r := range s {
		return strings.ToUpper(string(r)) + s[len(string(r)):]
	}
	return s
}

var FenceLine = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})")

var NonSlug = regexp.MustCompile(`[^a-z0-9]+`)

// shallowHeading is a Markdown heading of level 1 or 2.
var shallowHeading = regexp.MustCompile(`^( {0,3})#{1,2}(\s|$)`)

const SnippetLen = 280 // runes kept of prompts, texts and findings

const BodyLen = 4000 // runes kept of a message shown whole (the agent's last one)

// AgentLine puts text on one line, its white space single spaces, cut to n characters.
func AgentLine(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}

// BlockedText is a reason a ticket was not closed out, trimmed and cut at BlockedLen runes: every
// line of a refusal fits, one per repo of the ticket.
func BlockedText(s string) string {
	cut, _ := CutRunes(strings.TrimSpace(s), BlockedLen)
	return cut
}

// CutRunes cuts s to n runes, reporting whether it did.
func CutRunes(s string, n int) (string, bool) {
	if utf8.RuneCountInString(s) <= n {
		return s, false
	}
	return string([]rune(s)[:n]) + "…", true
}

func DashQuote(s string) string {
	if dashShellSafe.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// TidyQuote is a title as the prompt quotes it: one line, without control characters or the quote
// marks, cut at tidyMaxCandidate characters.
func TidyQuote(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == '«' || r == '»' {
			return ' '
		}
		return r
	}, s)
	return AgentLine(s, tidyMaxCandidate)
}

const BlockedLen = 2000 // runes kept of why a ticket was not closed out, which the drawer shows whole

var dashShellSafe = regexp.MustCompile(`^[A-Za-z0-9_@%+=:,./-]+$`)

const tidyMaxCandidate = 100 // characters of a candidate's title
