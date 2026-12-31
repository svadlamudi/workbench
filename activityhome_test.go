package main

import (
	"errors"
	"go/ast"
	"go/parser"
	"go/printer"
	"go/token"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// Under go test a server's activity store keeps its list in memory: with HOME a temp folder and every
// registrar main runs, a record added lands in the list and no activity.json appears in the data
// folder, whether File is unset or set as main sets it.
func TestActivityStoreKeepsNoFileUnderTest(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_DATA_HOME", "")
	file := filepath.Join(configpkg.DataDir(), "activity.json")
	if !strings.HasPrefix(file, home+string(filepath.Separator)) {
		t.Fatalf("the data folder %s is not under HOME %s", file, home)
	}
	was := activity.File
	t.Cleanup(func() { activity.File = was })
	for _, c := range []struct {
		name, file string
	}{
		{"File unset", ""},
		{"File set as main sets it", file},
	} {
		t.Run(c.name, func(t *testing.T) {
			activity.File = c.file
			s := serverpkg.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TmuxSocket: "cbt-acthome-" + textx.RandomHex(6), TicketsDir: t.TempDir(), SpacesDir: t.TempDir()})
			// the routes start work that writes under HOME (the terminals' tmux config): it ends before
			// HOME goes, however long a loaded machine stalls it
			terminal.StallStartup(t, s, 20*time.Second)
			s.Routes(http.NewServeMux(), http.NotFoundHandler())
			t.Cleanup(func() { testkit.StopFeatures(t, s.StopFeatures) })
			a := activity.Of(s)
			added := a.Note(activity.Record{Kind: activity.KindFail, Key: "PROJ-1", Text: "Not pushed: api: rejected"})
			if _, _, ok := a.Get(added.ID); !ok {
				t.Errorf("the record %s is not in the list", added.ID)
			}
			if _, err := os.Stat(file); !errors.Is(err, fs.ErrNotExist) {
				t.Errorf("%s: %v; want none", file, err)
			}
		})
	}
}

// main, and only main, gives the store its file: the data folder's activity.json, set before the
// routes are made (they make the store).
func TestMainGivesTheActivityStoreItsFile(t *testing.T) {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, "main.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	src := func(n ast.Node) string {
		var b strings.Builder
		_ = printer.Fprint(&b, fset, n)
		return b.String()
	}
	var said []string
	for _, d := range f.Decls {
		if fn, ok := d.(*ast.FuncDecl); ok && fn.Name.Name == "main" && fn.Recv == nil {
			for _, st := range fn.Body.List {
				switch text := src(st); {
				case strings.HasPrefix(text, "activity.File = "):
					said = append(said, text)
				case strings.Contains(text, ".Routes("):
					said = append(said, "routes")
				}
			}
		}
	}
	want := []string{`activity.File = filepath.Join(configpkg.DataDir(), "activity.json")`, "routes"}
	if !slices.Equal(said, want) {
		t.Errorf("main says %q; want %q", said, want)
	}
}
