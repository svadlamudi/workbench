package terminal

import (
	"fmt"
	"os"
	"strconv"
	"syscall"
	"unsafe"
)

// openPTY on linux: unlockpt is TIOCSPTLCK with 0 and ptsname is TIOCGPTN, /dev/pts/N; grantpt
// is a no-op with devpts. The master is opened O_NONBLOCK, so os.NewFile registers it with the
// runtime poller (epoll).
func openPTY() (*os.File, string, error) {
	fd, err := syscall.Open("/dev/ptmx", syscall.O_RDWR|syscall.O_NOCTTY|syscall.O_CLOEXEC|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, "", fmt.Errorf("open /dev/ptmx: %w", err)
	}
	var unlock int32
	if err := rawIoctl(fd, syscall.TIOCSPTLCK, unsafe.Pointer(&unlock)); err != nil {
		syscall.Close(fd)
		return nil, "", fmt.Errorf("TIOCSPTLCK: %w", err)
	}
	var n uint32
	if err := rawIoctl(fd, syscall.TIOCGPTN, unsafe.Pointer(&n)); err != nil {
		syscall.Close(fd)
		return nil, "", fmt.Errorf("TIOCGPTN: %w", err)
	}
	return os.NewFile(uintptr(fd), "/dev/ptmx"), "/dev/pts/" + strconv.FormatUint(uint64(n), 10), nil
}
