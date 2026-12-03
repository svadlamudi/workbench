//go:build darwin || linux

package testkit

// FlowIDs are the transitions of a JiraFlow: forward along the path, on to staged and to Done; back
// from progress to todo, from review to progress and from merged to review; and to Won't Do.
type FlowIDs struct {
	Start, Review, Merge, Stage, Done, Reopen, Unreview, Unmerge, WontDo string `json:"-"`
}

func MergeList(key string) string { return "jira workitem transition --id " + key + " -o json" }

func MergeMove(key, id string) string {
	return "jira workitem transition --id " + key + " --transition-id " + id
}
