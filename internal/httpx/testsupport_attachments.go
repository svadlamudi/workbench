//go:build darwin || linux

package httpx

import (
	"crypto/sha256"
	"encoding/hex"
)

// NameOf is the name a kept image of data with extension ext has.
func NameOf(data []byte, ext string) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])[:AttachHashLen] + ext
}
