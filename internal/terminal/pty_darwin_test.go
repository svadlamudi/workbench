package terminal

import (
	"errors"
	"os"
	"syscall"
	"testing"
)

// darwin refuses TIOCSWINSZ on a master whose slave was never opened, which is why startInPTY
// opens the slave first.
func TestDarwinWinsizeNeedsAnOpenSlave(t *testing.T) {
	master, slaveName, err := openPTY()
	if err != nil {
		t.Fatal(err)
	}
	defer master.Close()
	if err := setWinsize(master, 80, 24); !errors.Is(err, syscall.ENOTTY) {
		t.Fatalf("TIOCSWINSZ before the slave is opened = %v, want ENOTTY", err)
	}
	slave, err := os.OpenFile(slaveName, os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer slave.Close()
	if err := setWinsize(master, 80, 24); err != nil {
		t.Fatalf("TIOCSWINSZ with the slave open: %v", err)
	}
}
