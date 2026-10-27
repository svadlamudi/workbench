package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// textCases are the template engine's cases, which test/profile.test.js runs too.
type textCases struct {
	Fill []struct {
		Name, Tpl, Want string
		Vars            map[string]string
	}
	Check []struct {
		Name, Tpl, Error string
		Allowed          []string
	}
}

func readTextCases(t *testing.T) textCases {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "texts", "cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases textCases
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	return cases
}

func TestFillText(t *testing.T) {
	for _, c := range readTextCases(t).Fill {
		if got := fillText(c.Tpl, c.Vars); got != c.Want {
			t.Errorf("%s: fillText(%q) = %q, want %q", c.Name, c.Tpl, got, c.Want)
		}
	}
	if got := fillText("[[{a}", map[string]string{"a": "x"}); got != "[[x" {
		t.Errorf("a template checkText refuses is filled as %q", got)
	}
}

func TestCheckText(t *testing.T) {
	for _, c := range readTextCases(t).Check {
		err := checkText(c.Tpl, c.Allowed)
		if c.Error == "" && err != nil || c.Error != "" && (err == nil || !strings.Contains(err.Error(), c.Error)) {
			t.Errorf("%s: checkText(%q) = %v, want %q", c.Name, c.Tpl, err, c.Error)
		}
	}
	for tpl, want := range map[string]string{"bad \xff UTF-8": "not valid UTF-8", strings.Repeat("x", maxTemplate+1): "more than 65536"} {
		if err := checkText(tpl, nil); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("checkText(%.20q) = %v, want %q", tpl, err, want)
		}
	}
}

// A text is its replacement in the settings' texts, else the profile's texts folder's, else the
// built-in, which is none for one code builds.
func TestText(t *testing.T) {
	c := &config{builtin: &settingDefaults{}, Texts: map[string]string{"ui.status_starting": "From the settings"},
		textFiles: map[string]string{"ui.status_starting": "From the file", "ui.status_exited": "From the file too"}}
	for id, want := range map[string]string{"ui.status_starting": "From the settings", "ui.status_exited": "From the file too",
		"ui.approve_finish_note": textIDs["ui.approve_finish_note"].builtin, "agent.workflow": ""} {
		if got := c.text(id); got != want {
			t.Errorf("text(%s) = %q, want %q", id, got, want)
		}
	}
	defaults := &config{builtin: &settingDefaults{Texts: map[string]string{"ui.status_exited": "The default's"}}}
	if got := defaults.text("ui.status_exited"); got != "The default's" {
		t.Errorf("the built-in defaults' text: %q", got)
	}
	if got := (&config{builtin: defaults.builtin, Texts: map[string]string{}}).text("ui.status_exited"); got != textIDs["ui.status_exited"].builtin {
		t.Errorf("texts set empty: %q", got)
	}
	for _, id := range uiTexts {
		if spec, ok := textIDs[id]; !ok || spec.builtin == "" || len(spec.placeholders) != 0 {
			t.Errorf("%s: %+v", id, spec)
		}
	}
}

// The profile's texts folder holds a text per file, <id>.md: one of no text, or that uses what its
// text does not take, stops the start; a link is refused; another file is not read.
func TestTextFiles(t *testing.T) {
	path := writeConfigFile(t, `{"password":"pw","secret":"s"}`)
	dir := filepath.Join(filepath.Dir(path), "profile")
	writeFile(t, filepath.Join(dir, "texts", "ui.status_exited.md"), "\nGone before it wrote the ledger\n\n")
	writeFile(t, filepath.Join(dir, "texts", "notes.txt"), "not a text")
	c, err := loadConfig(path)
	if err != nil || c.text("ui.status_exited") != "Gone before it wrote the ledger" {
		t.Fatalf("a text file: %v, %v", c, err)
	}
	for name, want := range map[string]string{"ui.no_such.md": `"ui.no_such" is no text Workbench has`, "ui.status_starting.md": "{key} is not a placeholder here"} {
		file := filepath.Join(dir, "texts", name)
		writeFile(t, file, "{key} starts")
		if _, err := loadConfig(path); err == nil || !strings.Contains(err.Error(), want) || !strings.Contains(err.Error(), file) {
			t.Errorf("%s: %v, want an error naming the file that says %s", name, err, want)
		}
		os.Remove(file)
	}
	link := filepath.Join(dir, "texts", "ui.approve_finish_note.md")
	if err := os.Symlink(filepath.Join(dir, "texts", "ui.status_exited.md"), link); err != nil {
		t.Fatal(err)
	}
	if _, err := loadConfig(path); err == nil || !strings.Contains(err.Error(), "not a regular file") {
		t.Errorf("a link: %v", err)
	}
}
