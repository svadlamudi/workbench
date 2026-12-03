//go:build darwin || linux

package server

import (
	"io/fs"
	"os"
	"strconv"
	"syscall"
)

const accessWrite = 2 // W_OK

// fileStamp changes whenever the file does: its modification time, size or inode (an atomic save, a
// Claude session's included, replaces the inode).
func fileStamp(fi fs.FileInfo) string {
	stamp := strconv.FormatInt(fi.ModTime().UnixNano(), 36) + "-" + strconv.FormatInt(fi.Size(), 36)
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		stamp += "-" + strconv.FormatUint(uint64(st.Ino), 36)
	}
	return stamp
}

// canWrite reports whether this user may write path, as the kernel decides: permissions, ACLs and
// immutable flags.
func canWrite(path string) bool {
	return syscall.Access(path, accessWrite) == nil
}

// syncDir flushes a directory, so a rename in it survives a crash.
func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
}
