package hangup

import (
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"syscall"
	"testing"
)

// The test binary is its own helper: run under nohup with HANGUP_HELPER set, it starts a shell that
// hangs itself up and prints how the shell ended, calling Keep first when the mode is "keep".
func TestMain(m *testing.M) {
	if mode := os.Getenv("HANGUP_HELPER"); mode != "" {
		os.Exit(helper(mode))
	}
	os.Exit(m.Run())
}

func helper(mode string) int {
	if !signal.Ignored(syscall.SIGHUP) {
		fmt.Println("started with SIGHUP not ignored")
		return 1
	}
	if mode == "keep" {
		Keep()
	}
	cmd := exec.Command("/bin/sh", "-c", "kill -HUP $$; exit 3")
	_ = cmd.Run()
	fmt.Println(cmd.ProcessState)
	return 0
}

// A process started under nohup passes the ignored SIGHUP on to the programs it starts, so a hangup
// cannot end them; after Keep it can.
func TestKeepLetsAHangupEndAProgramStartedUnderNohup(t *testing.T) {
	nohup, err := exec.LookPath("nohup")
	if err != nil {
		t.Skip("no nohup")
	}
	for _, c := range []struct{ mode, want string }{
		{"plain", "exit status 3"},
		{"keep", "signal: hangup"},
	} {
		cmd := exec.Command(nohup, os.Args[0], "-test.run=^$")
		cmd.Env = append(os.Environ(), "HANGUP_HELPER="+c.mode)
		out, err := cmd.Output()
		if got := strings.TrimSpace(string(out)); err != nil || got != c.want {
			t.Errorf("%s: the program ended %q (%v), want %q", c.mode, got, err, c.want)
		}
	}
}
