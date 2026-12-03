package review

import (
	"os"
	"syscall"
	"time"
)

// accessed is when a file was last read, as its lstat says.
func accessed(fi os.FileInfo) time.Time {
	return time.Unix(fi.Sys().(*syscall.Stat_t).Atimespec.Unix())
}
