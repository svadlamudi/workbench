package writes

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/svadlamudi/workbench/internal/httpx"
)

// SampleMarker is the file at the root of the sample workspace (POST /api/setup/sample) that marks
// it: nothing in it reaches anyone.
const SampleMarker = ".workbench-sample"

// ErrSample is the refusal of a write for the sample workspace.
var ErrSample = errors.New("the sample workspace never pushes, opens PRs or writes to Jira or Slack")

// sampleWriteRoutes are the routes that reach someone outside the machine: GitHub, Jira, Slack and
// the ticket tool's commits, pushes and PRs.
var sampleWriteRoutes = []string{"/api/github/", "/api/jira/", "/api/prs/", "/api/reviews/github", "/api/reviews/slack", "/api/reviews/adds", "/api/reviews/pr-feedback",
	"/api/tickets/submit", "/api/tickets/push", "/api/tickets/merge", "/api/tickets/jira-merged", "/api/tickets/track", "/api/tickets/message", "/api/agent/write"}

// IsSample reports whether root, or a folder above it, is the sample workspace.
func IsSample(root string) bool {
	if root == "" {
		return false
	}
	dir := filepath.Clean(root)
	for range 4 {
		if _, err := os.Stat(filepath.Join(dir, SampleMarker)); err == nil {
			return true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return false
		}
		dir = parent
	}
	return false
}

// RefuseSample is ErrSample for a write whose workspace is the sample, else nil.
func RefuseSample(root string) error {
	if IsSample(root) {
		return ErrSample
	}
	return nil
}

func sampleWrite(path string) bool {
	for _, p := range sampleWriteRoutes {
		if path == p || strings.HasSuffix(p, "/") && strings.HasPrefix(path, p) || strings.HasPrefix(path, p+"/") {
			return true
		}
	}
	return false
}

// SampleGuard refuses, with 403, a write route of sampleWriteRoutes whose request names the sample
// workspace: its root or its key, as samples() lists them, in the query or the body.
func SampleGuard(samples func() []string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || !sampleWrite(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		names := samples()
		if len(names) == 0 {
			next.ServeHTTP(w, r)
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, MaxWriteBody+1))
		if err != nil {
			httpx.HTTPErr(w, http.StatusBadRequest, err)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		if len(body) > MaxWriteBody {
			httpx.HTTPErr(w, http.StatusRequestEntityTooLarge, errors.New("request body too large"))
			return
		}
		for _, name := range names {
			if namesWord(body, name) || namesWord([]byte(r.URL.RawQuery), name) {
				WriteFailure(w, http.StatusForbidden, "", ErrSample)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// names_ reports whether text holds name as a whole word: PROJ-12 is in "PROJ-12-sample" and
// "PROJ-12 ", not in "PROJ-123".
func namesWord(text []byte, name string) bool {
	if name == "" {
		return false
	}
	for i := 0; ; {
		j := bytes.Index(text[i:], []byte(name))
		if j < 0 {
			return false
		}
		end := i + j + len(name)
		if end == len(text) || !isWordByte(text[end]) {
			return true
		}
		i = end
	}
}

func isWordByte(b byte) bool {
	return b >= '0' && b <= '9' || b >= 'A' && b <= 'Z' || b >= 'a' && b <= 'z' || b == '_'
}
