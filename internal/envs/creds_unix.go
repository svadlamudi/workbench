//go:build darwin || linux

package envs

import (
	"io/fs"
	"os"
	"syscall"
)

// ownFile says whether the file is the user's that Workbench runs as.
func ownFile(info fs.FileInfo) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(st.Uid) == os.Getuid()
}
