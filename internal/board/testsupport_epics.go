//go:build darwin || linux

package board

var (
	Widgets  = &IssueParent{Key: "DEMO-1", Summary: "Widgets", Type: "Epic"}
	WidgetUI = &IssueParent{Key: "DEMO-32", Summary: "Widget UI", Type: "Story", Epic: &EpicRef{Key: "DEMO-1", Summary: "Widgets"}}
	Reports  = &IssueParent{Key: "DEMO-9", Summary: "Legacy reports", Type: "Epic"}
)
