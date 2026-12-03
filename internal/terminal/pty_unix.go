//go:build darwin || linux

package terminal

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"syscall"
	"unsafe"
)

// winsize is struct winsize of <sys/ttycom.h> (darwin) and <asm-generic/termios.h> (linux).
type winsize struct {
	Rows, Cols, XPixel, YPixel uint16
}

// ioctl goes through SyscallConn, so the master stays non-blocking and in the runtime poller:
// read deadlines work and Close interrupts a pending Read. Never call Fd() on a master.
func ioctl(f *os.File, req uintptr, arg unsafe.Pointer) error {
	rc, err := f.SyscallConn()
	if err != nil {
		return err
	}
	var errno syscall.Errno
	if err := rc.Control(func(fd uintptr) {
		_, _, errno = syscall.Syscall(syscall.SYS_IOCTL, fd, req, uintptr(arg))
	}); err != nil {
		return err
	}
	if errno != 0 {
		return errno
	}
	return nil
}

// rawIoctl is ioctl on a descriptor that has no *os.File yet.
func rawIoctl(fd int, req uintptr, arg unsafe.Pointer) error {
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, uintptr(fd), req, uintptr(arg)); errno != 0 {
		return errno
	}
	return nil
}

// setWinsize sets the terminal size of a master; the child's process group gets SIGWINCH.
func setWinsize(master *os.File, cols, rows int) error {
	if cols < 1 || rows < 1 || cols > 0xffff || rows > 0xffff {
		return fmt.Errorf("invalid terminal size %dx%d", cols, rows)
	}
	ws := winsize{Rows: uint16(rows), Cols: uint16(cols)}
	return ioctl(master, syscall.TIOCSWINSZ, unsafe.Pointer(&ws))
}

// startInPTY starts cmd as a session leader whose controlling terminal is a new PTY of the given
// size and returns the master. The parent's copy of the slave is closed, so reading the master
// reports the end (see ptyExited) once the child side is gone.
func startInPTY(cmd *exec.Cmd, cols, rows int) (*os.File, error) {
	master, slaveName, err := openPTY()
	if err != nil {
		return nil, err
	}
	slaveFD, err := syscall.Open(slaveName, syscall.O_RDWR|syscall.O_NOCTTY|syscall.O_CLOEXEC, 0)
	if err != nil {
		master.Close()
		return nil, fmt.Errorf("open %s: %w", slaveName, err)
	}
	slave := os.NewFile(uintptr(slaveFD), slaveName)
	defer slave.Close()
	// darwin refuses TIOCSWINSZ on the master with ENOTTY until the slave has been opened.
	if err := setWinsize(master, cols, rows); err != nil {
		master.Close()
		return nil, fmt.Errorf("TIOCSWINSZ: %w", err)
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setsid = true
	cmd.SysProcAttr.Setctty = true
	cmd.SysProcAttr.Ctty = 0 // a descriptor number in the child: stdin, the slave
	if err := cmd.Start(); err != nil {
		master.Close()
		return nil, err
	}
	return master, nil
}

// ptyExited reports whether an error reading a master means the child side is gone: darwin
// reports EOF once the last slave descriptor closes, linux EIO.
func ptyExited(err error) bool {
	return errors.Is(err, io.EOF) || errors.Is(err, syscall.EIO)
}
