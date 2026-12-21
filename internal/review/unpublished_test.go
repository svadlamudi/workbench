package review

import "testing"

// Unpublished counts the drafts nothing took yet: no round sent them, no publish posted them (M-29).
func TestUnpublishedCountsDraftsNothingTook(t *testing.T) {
	const ws = "/home/me/ws/review-proj-12"
	cases := []struct {
		name     string
		comments []ReviewComment
		want     int
	}{
		{"none", nil, 0},
		{"a draft and an outdated draft", []ReviewComment{{Status: ReviewDraft}, {Status: ReviewOutdated}}, 2},
		{"one left out of a publish counts", []ReviewComment{{Status: ReviewDraft, Out: true}}, 1},
		{"posted to GitHub", []ReviewComment{{Status: ReviewDraft, GitHub: "https://github.com/acme/api/pull/1#pullrequestreview-1"}}, 0},
		{"sent in a round", []ReviewComment{{Status: ReviewSubmitted, Round: 1}, {Status: ReviewOutdated, Round: 2}}, 0},
		{"resolved", []ReviewComment{{Status: ReviewResolved}}, 0},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rv := &Reviews{byWS: map[string]*Review{ws: {Workspace: ws, Comments: c.comments}}}
			if got := rv.Unpublished(ws); got != c.want {
				t.Errorf("Unpublished = %d, want %d", got, c.want)
			}
		})
	}
	if got := (&Reviews{byWS: map[string]*Review{}}).Unpublished(ws); got != 0 {
		t.Errorf("no review: %d", got)
	}
}
