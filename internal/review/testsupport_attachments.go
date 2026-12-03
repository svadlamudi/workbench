//go:build darwin || linux

package review

import (
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// KeepImage keeps data in the attachments folder of cfg, as POST /api/attachments does.
func KeepImage(t *testing.T, cfg *configpkg.Config, data []byte) spaces.Attachment {
	t.Helper()
	return keepImageFor(t, cfg, "", data)
}

// keepImageFor keeps data for the review of ticket key, as POST /api/attachments?key=KEY does.
func keepImageFor(t *testing.T, cfg *configpkg.Config, key string, data []byte) spaces.Attachment {
	t.Helper()
	a, err := keepAttachment(cfg, key, data, testkit.AttachNow)
	if err != nil {
		t.Fatal(err)
	}
	return a
}
