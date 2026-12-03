package terminal

import (
	"errors"
	"fmt"
	"os"
	"syscall"
	"unsafe"
)

// openPTY is posix_openpt, grantpt, unlockpt and ptsname with darwin's ioctls. The master is
// opened O_NONBLOCK, so os.NewFile registers it with the runtime poller (kqueue).
func openPTY() (*os.File, string, error) {
	fd, err := syscall.Open("/dev/ptmx", syscall.O_RDWR|syscall.O_NOCTTY|syscall.O_CLOEXEC|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, "", fmt.Errorf("open /dev/ptmx: %w", err)
	}
	if err := rawIoctl(fd, syscall.TIOCPTYGRANT, nil); err != nil {
		syscall.Close(fd)
		return nil, "", fmt.Errorf("TIOCPTYGRANT: %w", err)
	}
	if err := rawIoctl(fd, syscall.TIOCPTYUNLK, nil); err != nil {
		syscall.Close(fd)
		return nil, "", fmt.Errorf("TIOCPTYUNLK: %w", err)
	}
	// TIOCPTYGNAME is _IOC(IOC_OUT, 't', 83, 128): the kernel copies out a NUL-terminated path.
	var name [(syscall.TIOCPTYGNAME >> 16) & 0x1fff]byte
	if err := rawIoctl(fd, syscall.TIOCPTYGNAME, unsafe.Pointer(&name[0])); err != nil {
		syscall.Close(fd)
		return nil, "", fmt.Errorf("TIOCPTYGNAME: %w", err)
	}
	n := 0
	for n < len(name) && name[n] != 0 {
		n++
	}
	if n == 0 || n == len(name) {
		syscall.Close(fd)
		return nil, "", errors.New("TIOCPTYGNAME returned no NUL-terminated name")
	}
	return os.NewFile(uintptr(fd), "/dev/ptmx"), string(name[:n]), nil
}
