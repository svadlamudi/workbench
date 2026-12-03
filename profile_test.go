package main

import (
	"bytes"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// -check-config prints ok, or each problem, and exits 1 then.
func TestCheckConfigCommand(t *testing.T) {
	var out bytes.Buffer
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s"}`)
	if code := runCheckConfig(path, &out); code != 0 || out.String() != "ok\n" {
		t.Errorf("ok: %d %q", code, out.String())
	}
	out.Reset()
	testkit.WriteFile(t, path, `{"password":"pw","secret":"s","refresh_every":"soon","dev_env":{"nmae":"x"}}`)
	testkit.WriteProfile(t, path, `{"listen":"x"}`)
	if code := runCheckConfig(path, &out); code != 1 || strings.Count(out.String(), "\n") != 3 || !strings.Contains(out.String(), "refresh_every") ||
		!strings.Contains(out.String(), `unknown key "dev_env.nmae"`) || !strings.Contains(out.String(), `may not set "listen"`) {
		t.Errorf("problems: %d %q", code, out.String())
	}
	if text := testkit.ReadText(t, path); !strings.Contains(text, `"refresh_every":"soon"`) {
		t.Errorf("-check-config wrote the config: %s", text)
	}
	out.Reset()
	if code := runCheckConfig(testkit.WriteConfigFile(t, `{"password":`), &out); code != 1 || out.String() == "ok\n" {
		t.Errorf("a config that does not parse: %d %q", code, out.String())
	}
}
