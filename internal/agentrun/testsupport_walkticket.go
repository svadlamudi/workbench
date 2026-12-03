//go:build darwin || linux

package agentrun

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// WaitJob waits for a job to end and returns its done event.
func WaitJob(t *testing.T, j *WalkJob) WalkEvent {
	t.Helper()
	if !testkit.Eventually(20*time.Second, func() bool { _, _, done, _ := j.Since(0); return done }) {
		t.Fatalf("job %s did not end", j.ID)
	}
	_, events, _, _ := j.Since(0)
	var done WalkEvent
	if err := json.Unmarshal(events[len(events)-1], &done); err != nil {
		t.Fatal(err)
	}
	return done
}
