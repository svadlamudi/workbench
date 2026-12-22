package review

import "testing"

// TestSending counts what Send round carries for the summary, as the client counts it once it reads
// the review (commentsutil.sendOf, its rows in test/commentsutil.test.js): a workspace not opened
// yet offers the Send round it will once opened (Z4-22).
func TestSending(t *testing.T) {
	c := func(status string, round int, out bool) ReviewComment {
		return ReviewComment{Status: status, Round: round, Out: out}
	}
	for _, tc := range []struct {
		name           string
		comments       []ReviewComment
		queued         []int
		going, in, out int
	}{
		{"nothing", nil, nil, 0, 0, 0},
		{"drafts go", []ReviewComment{c(ReviewDraft, 0, false), c(ReviewDraft, 0, false)}, nil, 2, 2, 0},
		{"a draft left out stays", []ReviewComment{c(ReviewDraft, 0, false), c(ReviewDraft, 0, true)}, nil, 1, 1, 1},
		{"an outdated draft goes, an outdated sent one does not", []ReviewComment{c(ReviewOutdated, 0, false), c(ReviewOutdated, 1, false)}, nil, 1, 1, 0},
		{"open comments of a round sent go again", []ReviewComment{c(ReviewDraft, 0, false), c(ReviewSubmitted, 1, false), c(ReviewSubmitted, 1, false)}, nil, 3, 1, 0},
		{"not those of a round still queued", []ReviewComment{c(ReviewDraft, 0, false), c(ReviewSubmitted, 1, false), c(ReviewSubmitted, 2, false)}, []int{2}, 2, 1, 0},
		{"resolved ones never", []ReviewComment{c(ReviewResolved, 1, false), c(ReviewDraft, 0, false)}, nil, 1, 1, 0},
		{"the demo's PROJ-12: 7 drafts, 3 outdated sent, 5 open sent", append(append(
			[]ReviewComment{c(ReviewDraft, 0, false), c(ReviewDraft, 0, false), c(ReviewDraft, 0, false), c(ReviewDraft, 0, false), c(ReviewDraft, 0, false), c(ReviewDraft, 0, false), c(ReviewDraft, 0, false)},
			c(ReviewOutdated, 1, false), c(ReviewOutdated, 1, false), c(ReviewOutdated, 1, false)),
			c(ReviewSubmitted, 1, false), c(ReviewSubmitted, 1, false), c(ReviewSubmitted, 1, false), c(ReviewSubmitted, 1, false), c(ReviewSubmitted, 1, false)), nil, 12, 7, 0},
	} {
		r := &Review{Comments: tc.comments}
		if going, in, out := r.sending(tc.queued); going != tc.going || in != tc.in || out != tc.out {
			t.Errorf("%s: sending = %d going, %d in, %d out; want %d, %d, %d", tc.name, going, in, out, tc.going, tc.in, tc.out)
		}
	}
}
