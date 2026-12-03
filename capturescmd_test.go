//go:build darwin || linux

package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/cli"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// The subcommands and the flags that read the config stop at a profile a start refuses: `workbench
// captures` moves nothing into the built-in docs folder, -print-config and -print-prompt print no
// built-in settings.
func TestSubcommandsStopAtABrokenProfile(t *testing.T) {
	e := cli.NewCapturesEnv(t)
	src := e.Capture("proj-1024_after_invoice.png", time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC))
	data, err := os.ReadFile(e.Cfg.ProfileFile)
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, e.Cfg.ProfileFile, strings.Replace(string(data), "{", `{"space_docs_folder": "notes",`, 1)+",")
	r := e.Run("PROJ-1024", "--from", e.From)
	if r.Code != cli.CapturesExitRefused || r.Out != "" || !strings.Contains(r.ErrOut, "cannot read the config") || !strings.Contains(r.ErrOut, e.Cfg.ProfileFile) {
		t.Errorf("captures: %+v", r)
	}
	if !testkit.Exists(src) || testkit.Exists(filepath.Join(e.Spaces, "PROJ-1024", "ticket-docs", config.SpaceCapturesFolder)) {
		t.Error("captures moved a capture with the profile left out")
	}
	var out bytes.Buffer
	if code := runPrintConfig(e.Cfg.Path, &out); code != 1 || out.Len() != 0 {
		t.Errorf("-print-config: %d %q", code, out.String())
	}
	if code := runPrintPrompt(e.Cfg.Path, "ticket", &out); code != 1 || out.Len() != 0 {
		t.Errorf("-print-prompt: %d %q", code, out.String())
	}
}
