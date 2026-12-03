package testkit

import (
	"os"
	"os/exec"
	"slices"
)

// pasteDumper is the test binary as a pane program standing in for claude, whichever package's tests
// it belongs to, when CB_PASTE_DUMPER is set: it puts its terminal in raw mode, asks for bracketed
// paste in mode bp (not in nobp), creates <log>.ready, and appends every byte it reads to the log
// named after "--".
func pasteDumper(mode string) {
	log := os.Args[slices.Index(os.Args, "--")+1]
	stty := exec.Command("stty", "raw", "-echo")
	stty.Stdin = os.Stdin
	if stty.Run() != nil {
		os.Exit(2)
	}
	if mode == "bp" {
		_, _ = os.Stdout.WriteString("\x1b[?2004h")
	}
	f, err := os.OpenFile(log, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil || os.WriteFile(log+".ready", nil, 0o600) != nil {
		os.Exit(1)
	}
	buf := make([]byte, 4096)
	for {
		n, err := os.Stdin.Read(buf)
		if n > 0 {
			_, _ = f.Write(buf[:n])
		}
		if err != nil {
			os.Exit(0)
		}
	}
}
