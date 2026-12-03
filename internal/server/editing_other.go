//go:build !darwin && !linux

package server

import (
	"io/fs"
	"os"
	"strconv"
)

// fileStamp changes whenever the file does: its modification time or size.
func fileStamp(fi fs.FileInfo) string {
	return strconv.FormatInt(fi.ModTime().UnixNano(), 36) + "-" + strconv.FormatInt(fi.Size(), 36)
}

// canWrite reports whether path is writable by its permission bits (the read-only attribute).
func canWrite(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && (fi.IsDir() || fi.Mode().Perm()&0o200 != 0)
}

func syncDir(string) {}
