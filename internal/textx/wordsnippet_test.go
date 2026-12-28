package textx

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestWordSnippet(t *testing.T) {
	for _, tc := range []struct {
		name, in string
		n        int
		want     string
	}{
		{name: "short", in: "Run the tests", n: 12, want: "Run the…"},
		{name: "fits", in: "Run the tests", n: 13, want: "Run the tests"},
		{name: "trimmed first", in: "  Run the tests \n", n: 13, want: "Run the tests"},
		{name: "cut inside a word", in: "Run the tests now", n: 15, want: "Run the tests…"},
		{name: "cut on a space", in: "Run the tests now", n: 14, want: "Run the tests…"},
		{name: "a word ends at the limit, more follows", in: "Run the tests now", n: 13, want: "Run the…"},
		{name: "punctuation before the cut", in: "Run it, then the tests", n: 10, want: "Run it…"},
		{name: "a newline is a boundary", in: "Run\nthe tests", n: 7, want: "Run…"},
		{name: "one word longer than the limit", in: "abcdefghij klm", n: 6, want: "abcde…"},
		{name: "runes, not bytes", in: "héllo wörld ünd", n: 12, want: "héllo wörld…"},
		{name: "a TextSnippet cut", in: TextSnippet(strings.Repeat("word ", 56) + "tail"), n: SnippetLen, want: strings.TrimSpace(strings.Repeat("word ", 56)) + "…"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := WordSnippet(tc.in, tc.n)
			if got != tc.want {
				t.Errorf("WordSnippet(%q, %d) = %q, want %q", tc.in, tc.n, got, tc.want)
			}
			if n := utf8.RuneCountInString(got); n > tc.n {
				t.Errorf("%d runes, over %d", n, tc.n)
			}
		})
	}
}
