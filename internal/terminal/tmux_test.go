//go:build darwin || linux

package terminal

import (
	"bytes"
	"cmp"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

func TestEscapeArg(t *testing.T) {
	for in, want := range map[string]string{
		"": "", "plain": "plain", ";": `\;`, "a;": `a\;`, "a;;": `a;\;`, `a\;`: `a\\;`,
		"mid;dle": "mid;dle", `a\`: `a\`, "; x": "; x",
	} {
		if got := escapeArg(in); got != want {
			t.Errorf("escapeArg(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestTargets(t *testing.T) {
	if TargetSession("PROJ-1-claude") != "=PROJ-1-claude" || TargetPane("PROJ-1-claude") != "=PROJ-1-claude:" {
		t.Errorf("targets %q, %q", TargetSession("PROJ-1-claude"), TargetPane("PROJ-1-claude"))
	}
}

func TestSessionNameRe(t *testing.T) {
	for name, want := range map[string]bool{
		"PROJ-1003-claude": true, "codebrowse-sh-1": true, "a": true, "A_b-9": true, strings.Repeat("x", 64): true,
		"": false, "-x": false, "_x": false, "a.b": false, "a:b": false, "g#h": false, "a b": false, "ü": false,
		strings.Repeat("x", 65): false, "a;": false,
	} {
		if got := SessionNameRe.MatchString(name); got != want {
			t.Errorf("sessionNameRe(%q) = %v, want %v", name, got, want)
		}
	}
}

// fakeLocales makes a locale directory holding the given locales.
func fakeLocales(t *testing.T, names ...string) []string {
	t.Helper()
	dir := t.TempDir()
	for _, n := range names {
		if err := os.MkdirAll(filepath.Join(dir, n), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return []string{filepath.Join(dir, "missing"), dir}
}

// The terminals' environment: the user's identity and shell, else the login shell, PATH with
// ~/.local/bin first, a UTF-8 LANG, TMPDIR and the ssh agent, and nothing else.
func TestTmuxEnvironment(t *testing.T) {
	cfg := &configpkg.Config{LoginShell: "/bin/sh"}
	parent := map[string]string{
		"HOME": "/home/u", "USER": "u", "SHELL": "/bin/bash", "PATH": "/home/u/go/bin:/home/u/.local/bin:/usr/bin:/bin",
		"LC_CTYPE": "UTF-8", "TMPDIR": "/tmp/u/", "SSH_AUTH_SOCK": "/tmp/agent.sock",
		"XPC_SERVICE_NAME": "x", "XPC_FLAGS": "0", "GIT_OPTIONAL_LOCKS": "0", "GOTOOLCHAIN": "auto", "TMUX": "/tmp/t,1,0",
		"TMUX_PANE": "%1", "CLAUDECODE": "1", "CLAUDE_CODE_SESSION_ID": "abc", "ITERM_SESSION_ID": "w0", "LC_TERMINAL": "iTerm2",
	}
	want := []string{
		"HOME=/home/u", "USER=u", "LOGNAME=u", "SHELL=/bin/bash", "PATH=/home/u/.local/bin:/home/u/go/bin:/usr/bin:/bin",
		"LANG=en_US.UTF-8", "COLORTERM=truecolor", "TMPDIR=/tmp/u/", "SSH_AUTH_SOCK=/tmp/agent.sock",
	}
	if got := cfg.TmuxEnvironment(testkit.GetenvFrom(parent), fakeLocales(t, "UTF-8", "en_US.UTF-8")); !reflect.DeepEqual(got, want) {
		t.Errorf("got  %q\nwant %q", got, want)
	}
	bare := cfg.TmuxEnvironment(testkit.GetenvFrom(map[string]string{"HOME": "/home/u", "USER": "u"}), nil)
	if !slices.Contains(bare, "PATH=/home/u/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin") || !slices.Contains(bare, "LANG=en_US.UTF-8") ||
		!slices.Contains(bare, "SHELL=/bin/sh") {
		t.Errorf("without PATH, locale or SHELL: %q", bare)
	}
}

func TestPickUTF8Locale(t *testing.T) {
	dirs := fakeLocales(t, "UTF-8", "C.UTF-8", "en_US.UTF-8", "de_DE.UTF-8", "fr_FR.ISO8859-1", "en_GB.UTF-8@euro")
	for _, tc := range []struct {
		env  map[string]string
		want string
	}{
		{map[string]string{}, "en_US.UTF-8"},
		{map[string]string{"LANG": "de_DE.UTF-8"}, "de_DE.UTF-8"},
		{map[string]string{"LC_ALL": "C.UTF-8", "LANG": "de_DE.UTF-8"}, "C.UTF-8"},
		{map[string]string{"LC_CTYPE": "UTF-8", "LANG": "de_DE.UTF-8"}, "de_DE.UTF-8"}, // the bare codeset is no locale
		{map[string]string{"LANG": "UTF-8"}, "en_US.UTF-8"},
		{map[string]string{"LANG": "en_US.utf8"}, "en_US.UTF-8"}, // not installed
		{map[string]string{"LANG": "fr_FR.ISO8859-1"}, "en_US.UTF-8"},
		{map[string]string{"LANG": "en_GB.UTF-8@euro"}, "en_GB.UTF-8@euro"},
		{map[string]string{"LANG": "../de_DE.UTF-8"}, "en_US.UTF-8"},
		{map[string]string{"LANG": ".UTF-8"}, "en_US.UTF-8"},
	} {
		if got := configpkg.PickUTF8Locale(testkit.GetenvFrom(tc.env), dirs); got != tc.want {
			t.Errorf("%v: got %q, want %q", tc.env, got, tc.want)
		}
	}
}

func TestPrependPath(t *testing.T) {
	for _, tc := range []struct{ path, want string }{
		{"/usr/bin:/bin", "/l:/usr/bin:/bin"},
		{"/usr/bin:/l:/bin:/l", "/l:/usr/bin:/bin"},
		{"/l", "/l"},
		{"/usr/bin::/bin", "/l:/usr/bin:/bin"},
	} {
		if got := configpkg.PrependPath("/l", tc.path); got != tc.want {
			t.Errorf("prependPath(%q) = %q, want %q", tc.path, got, tc.want)
		}
	}
}

// A new session that meets a server on its way out ("server exited unexpectedly", nothing made) is
// asked again, up to newSessionTries times; any other failure is told at once.
func TestNewSessionAsksAgainPastAnExitingServer(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name      string
		exiting   int    // the calls that meet a server on its way out, from the first
		fails     string // what the call after them says on stderr, failing; "" makes the session
		wantCalls int
		wantErr   string
	}{
		{name: "a server up", wantCalls: 1},
		{name: "one on its way out", exiting: 1, wantCalls: 2},
		{name: "two on their way out", exiting: 2, wantCalls: 3},
		{name: "always on its way out", exiting: 9, wantCalls: 3, wantErr: "tmux new-session: no such session (server exited unexpectedly)"},
		{name: "a duplicate", fails: "duplicate session: s", wantCalls: 1, wantErr: "tmux new-session: session already exists (duplicate session: s)"},
		{name: "another failure", fails: "lost server", wantCalls: 1, wantErr: "tmux new-session: lost server"},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			calls := filepath.Join(dir, "calls")
			fails := "exit 0"
			if c.fails != "" {
				fails = "echo '" + c.fails + "' >&2; exit 1"
			}
			textx.WriteScript(t, filepath.Join(dir, "tmux"), fmt.Sprintf("#!/bin/sh\necho >> CALLS\nif [ $(wc -l < CALLS) -le %d ]; then echo 'server exited unexpectedly' >&2; exit 1; fi\n%s\n", c.exiting, fails), "CALLS", calls)
			tc := &TmuxCtl{Bin: filepath.Join(dir, "tmux"), Socket: "cbt-exiting", conf: os.DevNull, dir: dir}
			err := tc.NewSession(NewSessionCmd{Name: "s", Dir: dir, Cols: 80, Rows: 24, Argv: testkit.Sleeper})
			made, _ := os.ReadFile(calls)
			if got := fmt.Sprint(err); strings.Count(string(made), "\n") != c.wantCalls || got != cmp.Or(c.wantErr, "<nil>") {
				t.Errorf("%d calls, %s; want %d, %s", strings.Count(string(made), "\n"), got, c.wantCalls, cmp.Or(c.wantErr, "<nil>"))
			}
		})
	}
}

func TestNewSessionCommands(t *testing.T) {
	n := NewSessionCmd{Name: "PROJ-1-claude", Dir: "/w", Cols: 120, Rows: 40, Env: []string{"DISABLE_AUTO_UPDATE=true"},
		Argv: []string{"/bin/sh", "-lic", "exec x"}, Tags: [][2]string{{"@cb_kind", "claude"}, {"@cb_ticket", ""}}, KeepDead: true}
	got, err := n.commands()
	if err != nil {
		t.Fatal(err)
	}
	want := [][]string{
		{"new-session", "-d", "-s", "PROJ-1-claude", "-c", "/w", "-x", "120", "-y", "40", "-e", "DISABLE_AUTO_UPDATE=true", "--", "/bin/sh", "-lic", "exec x"},
		{"set-option", "-t", "=PROJ-1-claude:", "@cb_kind", "claude"},
		{"set-option", "-w", "-t", "=PROJ-1-claude:", "remain-on-exit", "on"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got  %q\nwant %q", got, want)
	}
	n.Dir = "/w/#{x}#H"
	if got, _ := n.commands(); got[0][5] != "/w/##{x}##H" {
		t.Errorf("directory %q: tmux expands it as a format", got[0][5])
	}
	n.Argv = []string{"vim"}
	if _, err := n.commands(); err == nil {
		t.Error("a single-element pane command would run through sh -c")
	}
}

func TestTmuxError(t *testing.T) {
	exit := errors.New("exit status 1")
	for _, tc := range []struct {
		stderr string
		want   error
	}{
		{"can't find session: x", ErrNoSession},
		{"no server running on /tmp/tmux-501/x", ErrNoSession},
		{"error connecting to /tmp/tmux-501/x (No such file or directory)", ErrNoSession},
		{"server exited unexpectedly", ErrNoSession},
		{"no current target", ErrNoSession},
		{"duplicate session: x", errSessionExists},
		{"respawn pane failed: pane x:0.0 still active", errPaneActive},
	} {
		if err := tmuxError("kill-session", tc.stderr, exit); !errors.Is(err, tc.want) || !strings.Contains(err.Error(), tc.stderr) {
			t.Errorf("%q -> %v", tc.stderr, err)
		}
	}
	if err := tmuxError("new-session", "", exit); errors.Is(err, ErrNoSession) || !strings.Contains(err.Error(), "exit status 1") {
		t.Errorf("empty stderr -> %v", err)
	}
}

func TestTmuxConfPath(t *testing.T) {
	if got := tmuxConfPath(testkit.GetenvFrom(map[string]string{"HOME": "/home/u"})); got != "/home/u/.cache/workbench/tmux.conf" {
		t.Errorf("got %s", got)
	}
	if got := tmuxConfPath(testkit.GetenvFrom(map[string]string{"HOME": "/home/u", "XDG_CACHE_HOME": "/c"})); got != "/c/workbench/tmux.conf" {
		t.Errorf("with XDG_CACHE_HOME: %s", got)
	}
}

func TestWriteTmuxConf(t *testing.T) {
	path := filepath.Join(t.TempDir(), "workbench", "tmux.conf")
	if err := writeTmuxConf(path); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(path); err != nil || !bytes.Equal(data, tmuxConf) {
		t.Fatalf("content differs: %v", err)
	}
	before, _ := os.Stat(path)
	if err := writeTmuxConf(path); err != nil {
		t.Fatal(err)
	}
	if after, _ := os.Stat(path); !os.SameFile(before, after) {
		t.Error("an up-to-date file was replaced")
	}
	if err := os.WriteFile(path, []byte("stale"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := writeTmuxConf(path); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(path); !bytes.Equal(data, tmuxConf) {
		t.Error("a stale file was kept")
	}
	if ents, _ := os.ReadDir(filepath.Dir(path)); len(ents) != 1 {
		t.Errorf("left files behind: %v", ents)
	}
}

// TestFileLimitHelperProcess is not a test: TestRaiseFileLimit runs the test binary with a low
// soft open-file limit and CB_RLIMIT_HELPER set, and it prints the limit its own child gets.
func TestFileLimitHelperProcess(t *testing.T) {
	mode := os.Getenv("CB_RLIMIT_HELPER")
	if mode == "" {
		return
	}
	if mode == "raise" {
		raiseFileLimit()
	}
	out, err := exec.Command("/bin/sh", "-c", "ulimit -S -n").Output()
	if err != nil {
		os.Exit(2)
	}
	fmt.Printf("LIMIT=%s", out)
	os.Exit(0)
}

func TestRaiseFileLimit(t *testing.T) {
	var lim syscall.Rlimit
	if err := syscall.Getrlimit(syscall.RLIMIT_NOFILE, &lim); err != nil || lim.Max <= 256 {
		t.Skip("the hard open-file limit leaves nothing to raise")
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	childLimit := func(mode string) int {
		cmd := exec.Command("/bin/sh", "-c", `ulimit -S -n 256 && exec "$0" -test.run='^TestFileLimitHelperProcess$'`, exe)
		cmd.Env = append(os.Environ(), "CB_RLIMIT_HELPER="+mode)
		out, err := cmd.Output()
		_, v, ok := strings.Cut(string(out), "LIMIT=")
		n, perr := strconv.Atoi(strings.TrimSpace(v))
		if err != nil || !ok || perr != nil {
			t.Fatalf("helper %s: %v, output %q", mode, err, out)
		}
		return n
	}
	if got := childLimit("keep"); got != 256 {
		t.Fatalf("without raiseFileLimit a child gets %d, want 256 (Go hands children the original limit)", got)
	}
	if got := childLimit("raise"); got <= 256 {
		t.Fatalf("after raiseFileLimit a child gets %d, want more than 256", got)
	}
}

// TestTmuxHelperProcess is not a test: tmux runs the test binary as a pane program. With
// CB_TMUX_HELPER=argv it writes the arguments after "--" as JSON to the file named first; with
// CB_TMUX_HELPER=bytes it appends every byte it reads, in hex, to that file.
func TestTmuxHelperProcess(t *testing.T) {
	mode := os.Getenv("CB_TMUX_HELPER")
	if mode == "" {
		return
	}
	args := os.Args[slices.Index(os.Args, "--")+1:]
	switch mode {
	case "argv":
		data, _ := json.Marshal(args[1:])
		_ = os.WriteFile(args[0]+".tmp", data, 0o600)
		_ = os.Rename(args[0]+".tmp", args[0])
	case "bytes":
		f, err := os.OpenFile(args[0], os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		if err != nil {
			os.Exit(1)
		}
		b := make([]byte, 1)
		for {
			n, err := os.Stdin.Read(b)
			if n == 1 {
				_, _ = f.WriteString(hex.EncodeToString(b) + " ")
			}
			if err != nil {
				break
			}
		}
	}
	os.Exit(0)
}

// Arguments reach the pane program and session options byte for byte: no shell runs, and
// escapeArg defuses tmux's ';' separator.
func TestTmuxArgumentsRoundTrip(t *testing.T) {
	tc := StartTestTmux(t)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	inputs := []string{"a;", ";", `a\;`, `a\\;`, "a;;", `a\`, "mid;dle", "$(id) `x` | ; & *", `'"`, "ünï 🚀",
		"#{session_name}", "~", "{", "}", "-e", "--", "line\nbreak", "/ticket PROJ-1\n\nDo X;"}
	for i, in := range inputs {
		out := filepath.Join(dir, strconv.Itoa(i)+".json")
		name := "rt" + strconv.Itoa(i)
		err := tc.NewSession(NewSessionCmd{Name: name, Dir: dir, Cols: 80, Rows: 24, Env: []string{"CB_TMUX_HELPER=argv", "CB_VALUE=" + in},
			Argv: []string{exe, "-test.run=^TestTmuxHelperProcess$", "--", out, in}, Tags: [][2]string{{"@cb_ticket", in}}, KeepDead: true})
		if err != nil {
			t.Fatalf("%q: %v", in, err)
		}
		if got := MustTmux(t, tc, "show-options", "-v", "-t", TargetPane(name), "@cb_ticket"); got != in {
			t.Errorf("option %q came back as %q", in, got)
		}
		if got := MustTmux(t, tc, "show-environment", "-t", TargetSession(name), "CB_VALUE"); got != "CB_VALUE="+in && !strings.Contains(in, "\n") {
			t.Errorf("environment %q came back as %q", in, got)
		}
		if !testkit.Eventually(5*time.Second, func() bool { _, err := os.Stat(out); return err == nil }) {
			t.Fatalf("%q: the pane program never ran", in)
		}
		var got []string
		data, _ := os.ReadFile(out)
		if err := json.Unmarshal(data, &got); err != nil || len(got) != 1 || got[0] != in {
			t.Errorf("argument %q arrived as %q", in, got)
		}
	}
}

// The pane starts in the directory asked for, even one whose name looks like a tmux format.
func TestTmuxNewSessionDirectory(t *testing.T) {
	tc := StartTestTmux(t)
	for i, name := range []string{"plain", "x#Hy", "c#{session_name}d", "a##b", "semi;"} {
		dir := filepath.Join(testkit.RealTempDir(t), name)
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		session := "dir" + strconv.Itoa(i)
		if err := tc.NewSession(NewSessionCmd{Name: session, Dir: dir, Cols: 80, Rows: 24, Argv: testkit.Sleeper}); err != nil {
			t.Fatal(err)
		}
		if got := MustTmux(t, tc, "display-message", "-p", "-t", TargetPane(session), "#{pane_current_path}"); got != dir {
			t.Errorf("%q: pane starts in %q", name, got)
		}
	}
}

// A program that exits at once still leaves its pane when KeepDead is set: the tags and
// remain-on-exit go to tmux with new-session in one call.
func TestTmuxNewSessionKeepsAQuickDeath(t *testing.T) {
	tc := StartTestTmux(t)
	err := tc.NewSession(NewSessionCmd{Name: "quick", Dir: t.TempDir(), Cols: 80, Rows: 24,
		Argv: []string{"/bin/sh", "-c", "exit 7"}, Tags: [][2]string{{"@cb_kind", "claude"}}, KeepDead: true})
	if err != nil {
		t.Fatal(err)
	}
	if !testkit.Eventually(5*time.Second, func() bool {
		return MustTmux(t, tc, "display-message", "-p", "-t", TargetPane("quick"), "#{pane_dead} #{pane_dead_status} #{@cb_kind}") == "1 7 claude"
	}) {
		t.Fatal("the dead pane did not stay with its status and tags")
	}
	if err := tc.NewSession(NewSessionCmd{Name: "quick", Dir: t.TempDir(), Cols: 80, Rows: 24, Argv: testkit.Sleeper}); !errors.Is(err, errSessionExists) {
		t.Errorf("duplicate session: %v", err)
	}
	if !tc.HasSession("quick") || tc.HasSession("qui") {
		t.Error("hasSession must match the name exactly")
	}
}

func TestTmuxConfInEffect(t *testing.T) {
	tc := StartTestTmux(t)
	if err := tc.NewSession(NewSessionCmd{Name: "conf", Dir: t.TempDir(), Cols: 100, Rows: 30, Argv: testkit.Sleeper}); err != nil {
		t.Fatal(err)
	}
	for option, want := range map[string]string{"prefix": "None", "status": "off", "mouse": "on", "history-limit": "50000"} {
		if got := MustTmux(t, tc, "show-options", "-gv", option); got != want {
			t.Errorf("%s = %q, want %q", option, got, want)
		}
	}
	if got := MustTmux(t, tc, "show-options", "-sv", "escape-time"); got != "10" {
		t.Errorf("escape-time = %s", got)
	}
	if got := MustTmux(t, tc, "display-message", "-p", "-t", TargetPane("conf"), "#{window_width}x#{window_height}"); got != "100x30" {
		t.Errorf("window %s, want 100x30: no status line takes a row", got)
	}
	env := MustTmux(t, tc, "show-environment", "-g")
	for _, leak := range []string{"CLAUDECODE", "GIT_OPTIONAL_LOCKS", "XPC_SERVICE_NAME", "ITERM_SESSION_ID"} {
		if strings.Contains(env, leak+"=") {
			t.Errorf("the server's environment has %s", leak)
		}
	}
}

// ready writes the config and re-applies it to a server that is already running.
func TestReadyAppliesTheConfigToARunningServer(t *testing.T) {
	tc := StartTestTmux(t)
	old := filepath.Join(t.TempDir(), "old.conf")
	if err := os.WriteFile(old, append(slices.Clone(tmuxConf), "\nset -s escape-time 300\nset -g status on\n"...), 0o600); err != nil {
		t.Fatal(err)
	}
	stale := *tc
	stale.conf = old
	if err := stale.NewSession(NewSessionCmd{Name: "old", Dir: t.TempDir(), Cols: 80, Rows: 24, Argv: testkit.Sleeper}); err != nil {
		t.Fatal(err)
	}
	if got := MustTmux(t, &stale, "show-options", "-sv", "escape-time"); got != "300" {
		t.Fatalf("setup: escape-time = %s", got)
	}
	fresh := *tc
	fresh.conf = filepath.Join(t.TempDir(), "cache", "workbench", "tmux.conf")
	tm := &Terminals{Tmux: &fresh}
	if err := tm.Ready(); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(fresh.conf); err != nil || !bytes.Equal(data, tmuxConf) {
		t.Fatalf("config not written: %v", err)
	}
	if got := MustTmux(t, tc, "show-options", "-sv", "escape-time"); got != "10" {
		t.Errorf("escape-time = %s after ready, want 10", got)
	}
	if got := MustTmux(t, tc, "show-options", "-gv", "status"); got != "off" {
		t.Errorf("status = %s after ready, want off", got)
	}
}

// attachClient attaches a tmux client to a session in a PTY, as a browser terminal does, and
// collects what it prints. Closing the master detaches it.
func attachClient(t *testing.T, tc *TmuxCtl, session string) (master *os.File, output func() string) {
	t.Helper()
	cmd := tc.attach(session)
	master, err := startInPTY(cmd, 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var out bytes.Buffer
	done := make(chan struct{})
	go func() {
		defer close(done)
		buf := make([]byte, 4096)
		for {
			n, err := master.Read(buf)
			mu.Lock()
			out.Write(buf[:n])
			mu.Unlock()
			if err != nil {
				return
			}
		}
	}()
	t.Cleanup(func() {
		master.Close()
		<-done
		reapTerminal(cmd)
	})
	if !testkit.Eventually(5*time.Second, func() bool {
		got, _ := tc.Run([]string{"display-message", "-p", "-t", TargetPane(session), "#{session_attached}"})
		return strings.TrimSpace(got) == "1"
	}) {
		t.Fatal("the client did not attach")
	}
	return master, func() string { mu.Lock(); defer mu.Unlock(); return out.String() }
}

// namedExe links the test binary under another name, which a pane's pane_current_command shows.
func namedExe(t *testing.T, dir, name string) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, name)
	if os.Link(exe, path) != nil {
		data, err := os.ReadFile(exe)
		if err != nil || os.WriteFile(path, data, 0o700) != nil {
			t.Fatalf("cannot copy the test binary to %s", path)
		}
	}
	return path
}

// Ctrl+Z reaches programs, but not claude: in a pane claude cannot really stop, so it would sit
// "suspended" for good. A pane is claude's when its session is a claude session or its program is
// named claude or, as the native installer names it, by a version.
func TestTmuxConfCtrlZ(t *testing.T) {
	tc := StartTestTmux(t)
	dir := t.TempDir()
	for _, c := range []struct {
		session, prog, kind string
		forwarded           bool
	}{
		{"named-claude", "claude", "", false},
		{"native-claude", "2.1.301", "", false},
		{"claude-session", "vim", keys.SessionClaude, false},
		{"vim", "vim", "", true},
		{"codex-session", "vim", keys.SessionCodex, true},
		{"versioned-name", "python3.12", "", true},
	} {
		t.Run(c.session, func(t *testing.T) {
			prog, log := filepath.Join(dir, c.prog), filepath.Join(dir, c.session+".log")
			if _, err := os.Stat(prog); err != nil {
				namedExe(t, dir, c.prog)
			}
			script := `stty raw -echo; exec "$0" -test.run='^TestTmuxHelperProcess$' -- "$1"`
			if err := tc.NewSession(NewSessionCmd{Name: c.session, Dir: dir, Cols: 80, Rows: 24, Env: []string{"CB_TMUX_HELPER=bytes"},
				Argv: []string{"/bin/sh", "-c", script, prog, log}, Tags: [][2]string{{"@cb_kind", c.kind}}}); err != nil {
				t.Fatal(err)
			}
			if !testkit.Eventually(5*time.Second, func() bool {
				_, err := os.Stat(log)
				return err == nil && MustTmux(t, tc, "display-message", "-p", "-t", TargetPane(c.session), "#{pane_current_command}") == c.prog
			}) {
				t.Fatalf("the pane does not run %s", c.prog)
			}
			master, _ := attachClient(t, tc, c.session)
			for _, key := range []string{"a", "\x1a", "b"} {
				if _, err := master.Write([]byte(key)); err != nil {
					t.Fatal(err)
				}
				time.Sleep(150 * time.Millisecond)
			}
			read := func() string { data, _ := os.ReadFile(log); return string(data) }
			if !testkit.Eventually(5*time.Second, func() bool { return strings.Contains(read(), "62") }) {
				t.Fatalf("the keys did not arrive: %q", read())
			}
			if got := strings.Contains(read(), "1a"); got != c.forwarded {
				t.Errorf("%s got %q: Ctrl+Z forwarded = %v, want %v", c.prog, read(), got, c.forwarded)
			}
		})
	}
}

var titleRe = regexp.MustCompile(`\x1b\][02];([^\x07\x1b]*)(?:\x07|\x1b\\)`)

// The title the browser terminal gets is the program's, and none while tmux titles the pane
// with the host name, its default.
func TestTmuxConfTitles(t *testing.T) {
	tc := StartTestTmux(t)
	for _, c := range []struct{ session, script, want string }{
		{"untitled", "exec sleep 300", ""},
		{"titled", `printf '\033]2;my title\033\\'; exec sleep 300`, "my title"},
	} {
		t.Run(c.session, func(t *testing.T) {
			if err := tc.NewSession(NewSessionCmd{Name: c.session, Dir: t.TempDir(), Cols: 80, Rows: 24, Argv: []string{"/bin/sh", "-c", c.script}}); err != nil {
				t.Fatal(err)
			}
			want := c.want
			if want == "" { // the case only means something while tmux shows the host
				host := MustTmux(t, tc, "display-message", "-p", "-t", TargetPane(c.session), "#{host}")
				if !testkit.Eventually(5*time.Second, func() bool {
					return MustTmux(t, tc, "display-message", "-p", "-t", TargetPane(c.session), "#{pane_title}") == host
				}) {
					t.Fatal("the pane's title is not the host name")
				}
			} else if !testkit.Eventually(5*time.Second, func() bool {
				return MustTmux(t, tc, "display-message", "-p", "-t", TargetPane(c.session), "#{pane_title}") == want
			}) {
				t.Fatal("the program's title did not reach tmux")
			}
			_, output := attachClient(t, tc, c.session)
			var titles [][]string
			if !testkit.Eventually(5*time.Second, func() bool { titles = titleRe.FindAllStringSubmatch(output(), -1); return len(titles) > 0 }) {
				t.Fatalf("no title sent: %q", output())
			}
			for _, m := range titles {
				if m[1] != want {
					t.Errorf("title %q sent, want %q", m[1], want)
				}
			}
		})
	}
}

// maxTmuxCommand stays within what this tmux takes in one call; run refuses longer calls itself
// with errCommandTooLong, which the ticket route can explain.
func TestTmuxCommandLimit(t *testing.T) {
	tc := StartTestTmux(t)
	if err := tc.NewSession(NewSessionCmd{Name: "lim", Dir: t.TempDir(), Cols: 80, Rows: 24, Argv: testkit.Sleeper}); err != nil {
		t.Fatal(err)
	}
	call := func(size int) []string { // a set-option of size bytes as the client packs it
		args := []string{"set-option", "-t", TargetPane("lim"), "@cb_pad"}
		return append(args, strings.Repeat("x", size-commandSize(args)-1))
	}
	accepts := func(size int) bool {
		return tc.Command(context.Background(), call(size)...).Run() == nil
	}
	lo, hi := 1<<10, 64<<10
	if !accepts(lo) || accepts(hi) {
		t.Fatalf("tmux takes %d bytes: %v, %d bytes: %v", lo, accepts(lo), hi, accepts(hi))
	}
	for hi-lo > 1 {
		if mid := (lo + hi) / 2; accepts(mid) {
			lo = mid
		} else {
			hi = mid
		}
	}
	t.Logf("tmux takes calls of up to %d bytes", lo)
	if lo < maxTmuxCommand {
		t.Fatalf("maxTmuxCommand (%d) is more than tmux takes (%d)", maxTmuxCommand, lo)
	}
	if _, err := tc.Run(call(maxTmuxCommand)); err != nil {
		t.Errorf("a call of maxTmuxCommand bytes: %v", err)
	}
	if _, err := tc.Run(call(maxTmuxCommand + 1)); !errors.Is(err, errCommandTooLong) {
		t.Errorf("a call one byte longer: %v", err)
	}
}

// The largest ticket launch the checks let through fits one tmux call: the key and model as long as
// allowed, the effort with the longest name, the first prompt at its cap (MaxTicketStart), the ticket
// operation's message at its own (MaxOpMessage) and the extra instructions the rest, the longest name
// the session can get, and long directories. A stand-in of exactly its size starts on tmux.
func TestTicketLaunchFitsTmux(t *testing.T) {
	tc := StartTestTmux(t)
	key := "A" + strings.Repeat("B", 50) + "-12345"
	cfg := &configpkg.Config{LoginShell: "/bin/sh", Operations: &configpkg.OperationsConfig{Ticket: configpkg.OpValue{Text: strings.Repeat("x", configpkg.MaxOpMessage-len(key)-1) + " {key}"}}}
	extra := strings.Repeat(`<a href="x">&amp;</a>`+"\n", MaxExtra)[:configpkg.MaxTicketStart-configpkg.MaxOpMessage-3] + "."
	in := TicketInput{Ticket: key, Model: strings.Repeat("m", 64), Effort: "medium", Extra: extra}
	l, err := newTicketLaunch(cfg, in, textx.NewUUID())
	if err != nil || len(l.prompt) != configpkg.MaxTicketStart {
		t.Fatalf("the largest first prompt: %d bytes, %v", len(l.prompt), err)
	}
	in.Extra += "x"
	if _, err := newTicketLaunch(cfg, in, textx.NewUUID()); err == nil {
		t.Fatal("a first prompt over its cap was taken")
	}
	cwd := filepath.Join(testkit.RealTempDir(t), strings.Repeat("c", 200))
	if err := os.Mkdir(cwd, 0o755); err != nil {
		t.Fatal(err)
	}
	tm := &Terminals{S: server.ServerWith(cfg), Claude: cfg.ClaudeCommand()}
	n := tm.ticketSession(l, numberedName(NameStem(l.key), maxNameNumber), textx.NewUUID(), cwd, "/"+strings.Repeat("w", 255)+"/"+l.key, 1000, 1000)
	if len(n.Name) != 64 {
		t.Fatalf("the longest session name is %q", n.Name)
	}
	cmds, err := n.commands()
	if err != nil {
		t.Fatal(err)
	}
	size := commandSize(tmuxArgs(cmds))
	t.Logf("the largest ticket launch takes %d of %d bytes", size, maxTmuxCommand)
	if size > maxTmuxCommand {
		t.Fatalf("the largest ticket launch takes %d bytes, more than maxTmuxCommand (%d)", size, maxTmuxCommand)
	}
	// The same call with sh -c in place of the login shell and claude: the script is padded to the
	// same length.
	pad := len(n.Argv[0]) + len(n.Argv[1]) + len(n.Argv[2]) - len("/bin/sh") - len("-c")
	n.Argv = append([]string{"/bin/sh", "-c", fmt.Sprintf("%-*s", pad, "exec sleep 300")}, n.Argv[3:]...)
	standIn, _ := n.commands()
	if got := commandSize(tmuxArgs(standIn)); got != size {
		t.Fatalf("the stand-in takes %d bytes, not %d", got, size)
	}
	if err := tc.NewSession(n); err != nil {
		t.Fatalf("tmux refused the largest ticket launch: %v", err)
	}
	if !testkit.Eventually(5*time.Second, func() bool {
		return MustTmux(t, tc, "display-message", "-p", "-t", TargetPane(n.Name), "#{pane_dead} #{pane_current_command}") == "0 sleep"
	}) {
		t.Errorf("pane %q", MustTmux(t, tc, "display-message", "-p", "-t", TargetPane(n.Name), "#{pane_dead} #{pane_current_command}"))
	}
}

func TestReadyReportsWhatIsMissing(t *testing.T) {
	for _, tc := range []struct {
		ctl  TmuxCtl
		want string
	}{
		{TmuxCtl{Socket: "x"}, "tmux is not installed"},
		{TmuxCtl{Bin: "/bin/tmux", Socket: "../x"}, "invalid tmux_socket"},
	} {
		tm := &Terminals{Tmux: &tc.ctl}
		if err := tm.Ready(); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("ready() = %v, want %q", err, tc.want)
		}
	}
}

// A start keeps the socket of before the rename while a real tmux server answers there, and logs which
// socket it took and why, also with a PATH that lacks tmux, as launchd's may, since it asks with the
// terminals' tmux (FindTmux); the first start after that server ended takes the default socket.
func TestSettleTmuxSocket_RealServer(t *testing.T) {
	bin := FindTmux()
	if bin == "" {
		t.Skip("tmux is not installed")
	}
	legacy := configpkg.WithLegacyTmuxSocket(t, "cbt-rn-"+textx.RandomHex(6))
	tmux := func(args ...string) error {
		cmd := exec.Command(bin, append([]string{"-f", os.DevNull, "-L", legacy}, args...)...)
		cmd.Env = TmuxClientEnv()
		return cmd.Run()
	}
	if err := tmux("new-session", "-d", "-s", "old", "--", "sleep", "60"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = tmux("kill-server")
		_ = os.Remove(filepath.Join("/tmp", fmt.Sprintf("tmux-%d", os.Getuid()), legacy))
	})
	logs := testkit.CaptureSlog(t)
	kept := &configpkg.Config{}
	kept.SettleTmuxSocket(TmuxServerAnswers)
	if got := kept.EffectiveTmuxSocket(); got != legacy || !strings.Contains(logs.String(), "socket="+legacy) {
		t.Fatalf("with a server on the old socket: %q, logged %q", got, logs)
	}
	t.Setenv("PATH", t.TempDir())
	if FindTmux() != "" {
		offPath := &configpkg.Config{}
		offPath.SettleTmuxSocket(TmuxServerAnswers)
		if got := offPath.EffectiveTmuxSocket(); got != legacy {
			t.Errorf("with a server on the old socket and no tmux on PATH: %q", got)
		}
	}
	if err := tmux("kill-server"); err != nil {
		t.Fatal(err)
	}
	moved := &configpkg.Config{}
	moved.SettleTmuxSocket(TmuxServerAnswers)
	if got := moved.EffectiveTmuxSocket(); got != configpkg.DefaultTmuxSocket || !strings.Contains(logs.String(), "socket="+configpkg.DefaultTmuxSocket) {
		t.Errorf("once that server ended: %q, logged %q", got, logs)
	}
}

// The probe tells no server from one it could not ask: tmux's "no server running" and "error
// connecting to" mean none, and so does a server without sessions; any other failure may hide a
// server, and is an error. A tmux stand-in answers as each would.
func TestTmuxServerAnswers(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	for _, tc := range []struct {
		name, script string
		live, failed bool
	}{
		{"no server", "echo 'no server running on /tmp/tmux-501/cbt-rn-probe' >&2; exit 1", false, false},
		{"a socket nothing listens on", "echo 'error connecting to /tmp/tmux-501/cbt-rn-probe (Connection refused)' >&2; exit 1", false, false},
		{"a server with sessions", "echo old", true, false},
		{"a server without sessions", "exit 0", false, false},
		{"another failure", "echo 'lost server' >&2; exit 1", false, true},
	} {
		textx.WriteScript(t, filepath.Join(dir, "tmux"), "#!/bin/sh\n"+tc.script+"\n")
		if live, err := TmuxServerAnswers("cbt-rn-probe"); live != tc.live || (err != nil) != tc.failed {
			t.Errorf("%s: %v, %v", tc.name, live, err)
		}
	}
}
