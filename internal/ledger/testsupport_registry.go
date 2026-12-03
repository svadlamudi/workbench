package ledger

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// WriteProc writes a registry file as Claude does, with the messaging socket the dashboard must not
// pass on.
func WriteProc(t *testing.T, dir string, pid int, p ClaudeProc) {
	t.Helper()
	data, err := json.Marshal(struct {
		ClaudeProc
		MessagingSocketPath string `json:"messagingSocketPath"`
		PeerProtocol        int    `json:"peerProtocol"`
	}{p, "/tmp/claude-messaging.sock", 1})
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(dir, fmt.Sprintf("%d.json", pid)), string(data))
}
