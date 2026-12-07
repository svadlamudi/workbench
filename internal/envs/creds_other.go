//go:build !darwin && !linux

package envs

import "io/fs"

// ownFile cannot tell a file's owner here: its mode alone guards it.
func ownFile(fs.FileInfo) bool { return true }
