package server

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"net/http"
	"runtime/debug"
)

// BuildID names what a page of this Workbench runs: a hash of the web files it serves (each one's
// path and bytes) and of the commit the binary was built from (vcs.revision, vcs.modified), when the
// build recorded one. A page that sees another id than the one it booted with is stale, and reloads
// itself at its next quiet moment (autoreload.js); a deploy of the same files and commit changes
// nothing.
func BuildID(web fs.FS, info *debug.BuildInfo) (string, error) {
	h := sha256.New()
	err := fs.WalkDir(web, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := fs.ReadFile(web, path)
		if err != nil {
			return err
		}
		fmt.Fprintf(h, "%s\x00%d\x00", path, len(data))
		h.Write(data)
		return nil
	})
	if err != nil {
		return "", err
	}
	if info != nil {
		for _, key := range []string{"vcs.revision", "vcs.modified"} {
			for _, st := range info.Settings {
				if st.Key == key {
					fmt.Fprintf(h, "%s=%s\x00", st.Key, st.Value)
				}
			}
		}
	}
	return hex.EncodeToString(h.Sum(nil))[:16], nil
}

// stampBuild tells every answer the build: X-WB-Build, which autoreload.js reads off the page's
// requests, and Server-Timing's wb-build, which a page reads off its own load
// (PerformanceNavigationTiming.serverTiming) as the build it booted with.
func (s *Server) stampBuild(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.Build != "" {
			h := w.Header()
			h.Set("X-WB-Build", s.Build)
			h.Add("Server-Timing", `wb-build;desc="`+s.Build+`"`)
		}
		next.ServeHTTP(w, r)
	})
}
