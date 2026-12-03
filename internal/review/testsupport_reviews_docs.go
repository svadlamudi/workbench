//go:build darwin || linux

package review

import (
	"fmt"
	"maps"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// Plan writes a doc of DEMO-7 in its space's docs folder and returns its path.
func (e *ReviewEnv) Plan(t *testing.T, name, text string) string {
	t.Helper()
	path := filepath.Join(e.Docs, name)
	testkit.WriteFile(t, path, text)
	return path
}

// oldDoc writes a doc of DEMO-7 in docs_dir, where the docs of before they moved to the space stay.
func (e *ReviewEnv) oldDoc(t *testing.T, name, text string) string {
	t.Helper()
	path := filepath.Join(e.docsDir, name)
	testkit.WriteFile(t, path, text)
	return path
}

// handoff writes DEMO-7's hand-off, the testdata's, in its space's docs folder and returns its path.
func (e *ReviewEnv) handoff(t *testing.T) string {
	t.Helper()
	return e.Plan(t, "DEMO-7-review.md", testkit.AsDemo(t, "PROJ-1024-review.md"))
}

// qaReport writes DEMO-7's report of QA run n, the testdata's QA 2, last modified at mtime, in its
// space's docs folder and returns its path.
func (e *ReviewEnv) qaReport(t *testing.T, n int, mtime time.Time) string {
	t.Helper()
	path := filepath.Join(e.Docs, fmt.Sprintf("DEMO-7-qa-%d.md", n))
	testkit.WriteStamped(t, path, strings.Replace(testkit.AsDemo(t, "PROJ-1024-qa-2.md"), "# DEMO-7 QA 2", fmt.Sprintf("# DEMO-7 QA %d", n), 1), mtime)
	return path
}

// docBody is a request adding a comment on lines start-end of a doc of DEMO-7 in its workspace, its
// plan unless doc names another: doc's fields set over its key and name, a nil one taken out.
func (e *ReviewEnv) docBody(doc map[string]any, start, end int, body string) map[string]any {
	d := map[string]any{"key": "DEMO-7", "name": testkit.DemoPlanName}
	maps.Copy(d, doc)
	maps.DeleteFunc(d, func(_ string, v any) bool { return v == nil })
	return map[string]any{"workspace": e.WS, "kind": commentDoc, "doc": d, "start": start, "end": end, "body": body}
}

// status sets DEMO-7's status in the ledger, as the ticket CLI does.
func (e *ReviewEnv) status(t *testing.T, s string) {
	t.Helper()
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-7.json"), fmt.Sprintf(`{"key": "DEMO-7", "title": "Review me", "status": %q}`+"\n", s))
}

// lineComment is a draft comment on line 6 of web/main.go in DEMO-7's workspace.
func (e *ReviewEnv) lineComment(t *testing.T, body string) ReviewComment {
	t.Helper()
	return e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": body})
}
