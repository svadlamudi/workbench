//go:build darwin || linux

package main

import (
	"bytes"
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
)

// startTestTmux returns a tmuxCtl for a private server (socket cbt-names-<random>) with the embedded
// config. The server is killed and its socket removed when the test ends; without tmux the test
// is skipped.
func startTestTmux(t *testing.T) *tmuxCtl {
	t.Helper()
	bin := findTmux()
	if bin == "" {
		t.Skip("tmux is not installed")
	}
	dir := t.TempDir()
	conf := filepath.Join(dir, "tmux.conf")
	if err := writeTmuxConf(conf); err != nil {
		t.Fatal(err)
	}
	env := (&config{LoginShell: "/bin/sh"}).tmuxEnvironment(os.Getenv, systemLocaleDirs)
	tc := &tmuxCtl{bin: bin, socket: "cbt-names-" + randomHex(6), conf: conf, env: env, dir: dir}
	t.Cleanup(func() {
		_ = tc.command(context.Background(), "kill-server").Run()
		_ = os.Remove(filepath.Join("/tmp", "tmux-"+strconv.Itoa(os.Getuid()), tc.socket))
	})
	return tc
}

func mustTmux(t *testing.T, tc *tmuxCtl, args ...string) string {
	t.Helper()
	out, err := tc.run(args)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimRight(out, "\n")
}

// sleeper is a pane program that just waits.
var sleeper = []string{"/bin/sh", "-c", "exec sleep 300"}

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
	if targetSession("PROJ-1-claude") != "=PROJ-1-claude" || targetPane("PROJ-1-claude") != "=PROJ-1-claude:" {
		t.Errorf("targets %q, %q", targetSession("PROJ-1-claude"), targetPane("PROJ-1-claude"))
	}
}

func TestSessionNameRe(t *testing.T) {
	for name, want := range map[string]bool{
		"PROJ-1003-claude": true, "codebrowse-sh-1": true, "a": true, "A_b-9": true, strings.Repeat("x", 64): true,
		"": false, "-x": false, "_x": false, "a.b": false, "a:b": false, "g#h": false, "a b": false, "ü": false,
		strings.Repeat("x", 65): false, "a;": false,
	} {
		if got := sessionNameRe.MatchString(name); got != want {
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

func getenvFrom(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

// The terminals' environment: the user's identity and shell, else the login shell, PATH with
// ~/.local/bin first, a UTF-8 LANG, TMPDIR and the ssh agent, and nothing else.
func TestTmuxEnvironment(t *testing.T) {
	cfg := &config{LoginShell: "/bin/sh"}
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
	if got := cfg.tmuxEnvironment(getenvFrom(parent), fakeLocales(t, "UTF-8", "en_US.UTF-8")); !reflect.DeepEqual(got, want) {
		t.Errorf("got  %q\nwant %q", got, want)
	}
	bare := cfg.tmuxEnvironment(getenvFrom(map[string]string{"HOME": "/home/u", "USER": "u"}), nil)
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
		if got := pickUTF8Locale(getenvFrom(tc.env), dirs); got != tc.want {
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
		if got := prependPath("/l", tc.path); got != tc.want {
			t.Errorf("prependPath(%q) = %q, want %q", tc.path, got, tc.want)
		}
	}
}

func TestNewSessionCommands(t *testing.T) {
	n := newSessionCmd{name: "PROJ-1-claude", dir: "/w", cols: 120, rows: 40, env: []string{"DISABLE_AUTO_UPDATE=true"},
		argv: []string{"/bin/sh", "-lic", "exec x"}, tags: [][2]string{{"@cb_kind", "claude"}, {"@cb_ticket", ""}}, keepDead: true}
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
	n.dir = "/w/#{x}#H"
	if got, _ := n.commands(); got[0][5] != "/w/##{x}##H" {
		t.Errorf("directory %q: tmux expands it as a format", got[0][5])
	}
	n.argv = []string{"vim"}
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
		{"can't find session: x", errNoSession},
		{"no server running on /tmp/tmux-501/x", errNoSession},
		{"error connecting to /tmp/tmux-501/x (No such file or directory)", errNoSession},
		{"duplicate session: x", errSessionExists},
		{"respawn pane failed: pane x:0.0 still active", errPaneActive},
	} {
		if err := tmuxError("kill-session", tc.stderr, exit); !errors.Is(err, tc.want) || !strings.Contains(err.Error(), tc.stderr) {
			t.Errorf("%q -> %v", tc.stderr, err)
		}
	}
	if err := tmuxError("new-session", "", exit); errors.Is(err, errNoSession) || !strings.Contains(err.Error(), "exit status 1") {
		t.Errorf("empty stderr -> %v", err)
	}
}

func TestTmuxConfPath(t *testing.T) {
	if got := tmuxConfPath(getenvFrom(map[string]string{"HOME": "/home/u"})); got != "/home/u/.cache/workbench/tmux.conf" {
		t.Errorf("got %s", got)
	}
	if got := tmuxConfPath(getenvFrom(map[string]string{"HOME": "/home/u", "XDG_CACHE_HOME": "/c"})); got != "/c/workbench/tmux.conf" {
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
	tc := startTestTmux(t)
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
		err := tc.newSession(newSessionCmd{name: name, dir: dir, cols: 80, rows: 24, env: []string{"CB_TMUX_HELPER=argv", "CB_VALUE=" + in},
			argv: []string{exe, "-test.run=^TestTmuxHelperProcess$", "--", out, in}, tags: [][2]string{{"@cb_ticket", in}}, keepDead: true})
		if err != nil {
			t.Fatalf("%q: %v", in, err)
		}
		if got := mustTmux(t, tc, "show-options", "-v", "-t", targetPane(name), "@cb_ticket"); got != in {
			t.Errorf("option %q came back as %q", in, got)
		}
		if got := mustTmux(t, tc, "show-environment", "-t", targetSession(name), "CB_VALUE"); got != "CB_VALUE="+in && !strings.Contains(in, "\n") {
			t.Errorf("environment %q came back as %q", in, got)
		}
		if !eventually(5*time.Second, func() bool { _, err := os.Stat(out); return err == nil }) {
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
	tc := startTestTmux(t)
	for i, name := range []string{"plain", "x#Hy", "c#{session_name}d", "a##b", "semi;"} {
		dir := filepath.Join(realTempDir(t), name)
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		session := "dir" + strconv.Itoa(i)
		if err := tc.newSession(newSessionCmd{name: session, dir: dir, cols: 80, rows: 24, argv: sleeper}); err != nil {
			t.Fatal(err)
		}
		if got := mustTmux(t, tc, "display-message", "-p", "-t", targetPane(session), "#{pane_current_path}"); got != dir {
			t.Errorf("%q: pane starts in %q", name, got)
		}
	}
}

// A program that exits at once still leaves its pane when keepDead is set: the tags and
// remain-on-exit go to tmux with new-session in one call.
func TestTmuxNewSessionKeepsAQuickDeath(t *testing.T) {
	tc := startTestTmux(t)
	err := tc.newSession(newSessionCmd{name: "quick", dir: t.TempDir(), cols: 80, rows: 24,
		argv: []string{"/bin/sh", "-c", "exit 7"}, tags: [][2]string{{"@cb_kind", "claude"}}, keepDead: true})
	if err != nil {
		t.Fatal(err)
	}
	if !eventually(5*time.Second, func() bool {
		return mustTmux(t, tc, "display-message", "-p", "-t", targetPane("quick"), "#{pane_dead} #{pane_dead_status} #{@cb_kind}") == "1 7 claude"
	}) {
		t.Fatal("the dead pane did not stay with its status and tags")
	}
	if err := tc.newSession(newSessionCmd{name: "quick", dir: t.TempDir(), cols: 80, rows: 24, argv: sleeper}); !errors.Is(err, errSessionExists) {
		t.Errorf("duplicate session: %v", err)
	}
	if !tc.hasSession("quick") || tc.hasSession("qui") {
		t.Error("hasSession must match the name exactly")
	}
}

func TestTmuxConfInEffect(t *testing.T) {
	tc := startTestTmux(t)
	if err := tc.newSession(newSessionCmd{name: "conf", dir: t.TempDir(), cols: 100, rows: 30, argv: sleeper}); err != nil {
		t.Fatal(err)
	}
	for option, want := range map[string]string{"prefix": "None", "status": "off", "mouse": "on", "history-limit": "50000"} {
		if got := mustTmux(t, tc, "show-options", "-gv", option); got != want {
			t.Errorf("%s = %q, want %q", option, got, want)
		}
	}
	if got := mustTmux(t, tc, "show-options", "-sv", "escape-time"); got != "10" {
		t.Errorf("escape-time = %s", got)
	}
	if got := mustTmux(t, tc, "display-message", "-p", "-t", targetPane("conf"), "#{window_width}x#{window_height}"); got != "100x30" {
		t.Errorf("window %s, want 100x30: no status line takes a row", got)
	}
	env := mustTmux(t, tc, "show-environment", "-g")
	for _, leak := range []string{"CLAUDECODE", "GIT_OPTIONAL_LOCKS", "XPC_SERVICE_NAME", "ITERM_SESSION_ID"} {
		if strings.Contains(env, leak+"=") {
			t.Errorf("the server's environment has %s", leak)
		}
	}
}

// ready writes the config and re-applies it to a server that is already running.
func TestReadyAppliesTheConfigToARunningServer(t *testing.T) {
	tc := startTestTmux(t)
	old := filepath.Join(t.TempDir(), "old.conf")
	if err := os.WriteFile(old, append(slices.Clone(tmuxConf), "\nset -s escape-time 300\nset -g status on\n"...), 0o600); err != nil {
		t.Fatal(err)
	}
	stale := *tc
	stale.conf = old
	if err := stale.newSession(newSessionCmd{name: "old", dir: t.TempDir(), cols: 80, rows: 24, argv: sleeper}); err != nil {
		t.Fatal(err)
	}
	if got := mustTmux(t, &stale, "show-options", "-sv", "escape-time"); got != "300" {
		t.Fatalf("setup: escape-time = %s", got)
	}
	fresh := *tc
	fresh.conf = filepath.Join(t.TempDir(), "cache", "workbench", "tmux.conf")
	tm := &terminals{tmux: &fresh}
	if err := tm.ready(); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(fresh.conf); err != nil || !bytes.Equal(data, tmuxConf) {
		t.Fatalf("config not written: %v", err)
	}
	if got := mustTmux(t, tc, "show-options", "-sv", "escape-time"); got != "10" {
		t.Errorf("escape-time = %s after ready, want 10", got)
	}
	if got := mustTmux(t, tc, "show-options", "-gv", "status"); got != "off" {
		t.Errorf("status = %s after ready, want off", got)
	}
}

// attachClient attaches a tmux client to a session in a PTY, as a browser terminal does, and
// collects what it prints. Closing the master detaches it.
func attachClient(t *testing.T, tc *tmuxCtl, session string) (master *os.File, output func() string) {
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
	if !eventually(5*time.Second, func() bool {
		got, _ := tc.run([]string{"display-message", "-p", "-t", targetPane(session), "#{session_attached}"})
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
	tc := startTestTmux(t)
	dir := t.TempDir()
	for _, c := range []struct {
		session, prog, kind string
		forwarded           bool
	}{
		{"named-claude", "claude", "", false},
		{"native-claude", "2.1.301", "", false},
		{"claude-session", "vim", sessionClaude, false},
		{"vim", "vim", "", true},
		{"codex-session", "vim", sessionCodex, true},
		{"versioned-name", "python3.12", "", true},
	} {
		t.Run(c.session, func(t *testing.T) {
			prog, log := filepath.Join(dir, c.prog), filepath.Join(dir, c.session+".log")
			if _, err := os.Stat(prog); err != nil {
				namedExe(t, dir, c.prog)
			}
			script := `stty raw -echo; exec "$0" -test.run='^TestTmuxHelperProcess$' -- "$1"`
			if err := tc.newSession(newSessionCmd{name: c.session, dir: dir, cols: 80, rows: 24, env: []string{"CB_TMUX_HELPER=bytes"},
				argv: []string{"/bin/sh", "-c", script, prog, log}, tags: [][2]string{{"@cb_kind", c.kind}}}); err != nil {
				t.Fatal(err)
			}
			if !eventually(5*time.Second, func() bool {
				_, err := os.Stat(log)
				return err == nil && mustTmux(t, tc, "display-message", "-p", "-t", targetPane(c.session), "#{pane_current_command}") == c.prog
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
			if !eventually(5*time.Second, func() bool { return strings.Contains(read(), "62") }) {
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
	tc := startTestTmux(t)
	for _, c := range []struct{ session, script, want string }{
		{"untitled", "exec sleep 300", ""},
		{"titled", `printf '\033]2;my title\033\\'; exec sleep 300`, "my title"},
	} {
		t.Run(c.session, func(t *testing.T) {
			if err := tc.newSession(newSessionCmd{name: c.session, dir: t.TempDir(), cols: 80, rows: 24, argv: []string{"/bin/sh", "-c", c.script}}); err != nil {
				t.Fatal(err)
			}
			want := c.want
			if want == "" { // the case only means something while tmux shows the host
				host := mustTmux(t, tc, "display-message", "-p", "-t", targetPane(c.session), "#{host}")
				if !eventually(5*time.Second, func() bool {
					return mustTmux(t, tc, "display-message", "-p", "-t", targetPane(c.session), "#{pane_title}") == host
				}) {
					t.Fatal("the pane's title is not the host name")
				}
			} else if !eventually(5*time.Second, func() bool {
				return mustTmux(t, tc, "display-message", "-p", "-t", targetPane(c.session), "#{pane_title}") == want
			}) {
				t.Fatal("the program's title did not reach tmux")
			}
			_, output := attachClient(t, tc, c.session)
			var titles [][]string
			if !eventually(5*time.Second, func() bool { titles = titleRe.FindAllStringSubmatch(output(), -1); return len(titles) > 0 }) {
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
	tc := startTestTmux(t)
	if err := tc.newSession(newSessionCmd{name: "lim", dir: t.TempDir(), cols: 80, rows: 24, argv: sleeper}); err != nil {
		t.Fatal(err)
	}
	call := func(size int) []string { // a set-option of size bytes as the client packs it
		args := []string{"set-option", "-t", targetPane("lim"), "@cb_pad"}
		return append(args, strings.Repeat("x", size-commandSize(args)-1))
	}
	accepts := func(size int) bool {
		return tc.command(context.Background(), call(size)...).Run() == nil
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
	if _, err := tc.run(call(maxTmuxCommand)); err != nil {
		t.Errorf("a call of maxTmuxCommand bytes: %v", err)
	}
	if _, err := tc.run(call(maxTmuxCommand + 1)); !errors.Is(err, errCommandTooLong) {
		t.Errorf("a call one byte longer: %v", err)
	}
}

// The largest ticket launch the checks let through fits one tmux call: the key and model as long as
// allowed, the effort with the longest name, the first prompt at its cap (maxTicketStart), the ticket
// operation's message at its own (maxOpMessage) and the extra instructions the rest, the longest name
// the session can get, and long directories. A stand-in of exactly its size starts on tmux.
func TestTicketLaunchFitsTmux(t *testing.T) {
	tc := startTestTmux(t)
	key := "A" + strings.Repeat("B", 50) + "-12345"
	cfg := &config{LoginShell: "/bin/sh", Operations: &operationsConfig{Ticket: opValue{Text: strings.Repeat("x", maxOpMessage-len(key)-1) + " {key}"}}}
	extra := strings.Repeat(`<a href="x">&amp;</a>`+"\n", maxExtra)[:maxTicketStart-maxOpMessage-3] + "."
	in := ticketInput{Ticket: key, Model: strings.Repeat("m", 64), Effort: "medium", Extra: extra}
	l, err := newTicketLaunch(cfg, in, newUUID())
	if err != nil || len(l.prompt) != maxTicketStart {
		t.Fatalf("the largest first prompt: %d bytes, %v", len(l.prompt), err)
	}
	in.Extra += "x"
	if _, err := newTicketLaunch(cfg, in, newUUID()); err == nil {
		t.Fatal("a first prompt over its cap was taken")
	}
	cwd := filepath.Join(realTempDir(t), strings.Repeat("c", 200))
	if err := os.Mkdir(cwd, 0o755); err != nil {
		t.Fatal(err)
	}
	tm := &terminals{s: serverWith(cfg), claude: cfg.claudeCommand()}
	n := tm.ticketSession(l, numberedName(nameStem(l.key), maxNameNumber), newUUID(), cwd, "/"+strings.Repeat("w", 255)+"/"+l.key, 1000, 1000)
	if len(n.name) != 64 {
		t.Fatalf("the longest session name is %q", n.name)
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
	pad := len(n.argv[0]) + len(n.argv[1]) + len(n.argv[2]) - len("/bin/sh") - len("-c")
	n.argv = append([]string{"/bin/sh", "-c", fmt.Sprintf("%-*s", pad, "exec sleep 300")}, n.argv[3:]...)
	standIn, _ := n.commands()
	if got := commandSize(tmuxArgs(standIn)); got != size {
		t.Fatalf("the stand-in takes %d bytes, not %d", got, size)
	}
	if err := tc.newSession(n); err != nil {
		t.Fatalf("tmux refused the largest ticket launch: %v", err)
	}
	if !eventually(5*time.Second, func() bool {
		return mustTmux(t, tc, "display-message", "-p", "-t", targetPane(n.name), "#{pane_dead} #{pane_current_command}") == "0 sleep"
	}) {
		t.Errorf("pane %q", mustTmux(t, tc, "display-message", "-p", "-t", targetPane(n.name), "#{pane_dead} #{pane_current_command}"))
	}
}

func TestReadyReportsWhatIsMissing(t *testing.T) {
	for _, tc := range []struct {
		ctl  tmuxCtl
		want string
	}{
		{tmuxCtl{socket: "x"}, "tmux is not installed"},
		{tmuxCtl{bin: "/bin/tmux", socket: "../x"}, "invalid tmux_socket"},
	} {
		tm := &terminals{tmux: &tc.ctl}
		if err := tm.ready(); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("ready() = %v, want %q", err, tc.want)
		}
	}
}

// A start keeps the socket of before the rename while a real tmux server answers there, and logs which
// socket it took and why, also with a PATH that lacks tmux, as launchd's may, since it asks with the
// terminals' tmux (findTmux); the first start after that server ended takes the default socket.
func TestSettleTmuxSocket_RealServer(t *testing.T) {
	bin := findTmux()
	if bin == "" {
		t.Skip("tmux is not installed")
	}
	legacy := withLegacyTmuxSocket(t, "cbt-rn-"+randomHex(6))
	tmux := func(args ...string) error {
		cmd := exec.Command(bin, append([]string{"-f", os.DevNull, "-L", legacy}, args...)...)
		cmd.Env = tmuxClientEnv()
		return cmd.Run()
	}
	if err := tmux("new-session", "-d", "-s", "old", "--", "sleep", "60"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = tmux("kill-server")
		_ = os.Remove(filepath.Join("/tmp", fmt.Sprintf("tmux-%d", os.Getuid()), legacy))
	})
	logs := captureSlog(t)
	kept := &config{}
	kept.settleTmuxSocket(tmuxServerAnswers)
	if got := kept.tmuxSocket(); got != legacy || !strings.Contains(logs.String(), "socket="+legacy) {
		t.Fatalf("with a server on the old socket: %q, logged %q", got, logs)
	}
	t.Setenv("PATH", t.TempDir())
	if findTmux() != "" {
		offPath := &config{}
		offPath.settleTmuxSocket(tmuxServerAnswers)
		if got := offPath.tmuxSocket(); got != legacy {
			t.Errorf("with a server on the old socket and no tmux on PATH: %q", got)
		}
	}
	if err := tmux("kill-server"); err != nil {
		t.Fatal(err)
	}
	moved := &config{}
	moved.settleTmuxSocket(tmuxServerAnswers)
	if got := moved.tmuxSocket(); got != defaultTmuxSocket || !strings.Contains(logs.String(), "socket="+defaultTmuxSocket) {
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
		writeScript(t, filepath.Join(dir, "tmux"), "#!/bin/sh\n"+tc.script+"\n")
		if live, err := tmuxServerAnswers("cbt-rn-probe"); live != tc.live || (err != nil) != tc.failed {
			t.Errorf("%s: %v, %v", tc.name, live, err)
		}
	}
}
