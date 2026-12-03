package tour

import (
	"bytes"
	"compress/flate"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

type TourStep struct {
	Title string `json:"title,omitempty"`
	File  string `json:"file"`
	Lines string `json:"lines,omitempty"`
	Note  string `json:"note,omitempty"`
}

type Tour struct {
	Title   string     `json:"title"`
	Project string     `json:"project,omitempty"`
	Steps   []TourStep `json:"steps"`
}

var rangeRe = regexp.MustCompile(`^L?(\d+)(?:-L?(\d+))?$`)

// EncodeTour is the value of #tour= for a walkthrough: its JSON, raw-deflated and base64url-encoded.
func EncodeTour(t *Tour) string {
	data, _ := json.Marshal(t)
	var buf bytes.Buffer
	w, _ := flate.NewWriter(&buf, flate.BestCompression)
	_, _ = w.Write(data)
	_ = w.Close()
	return base64.RawURLEncoding.EncodeToString(buf.Bytes())
}

// CheckStep validates the file and line ranges of a step, and rewrites the file
// relative to the project root when possible (shorter links).
func CheckStep(root string, st *TourStep) string {
	if st.File == "" {
		return "missing \"file\""
	}
	path := st.File
	if !filepath.IsAbs(path) {
		path = filepath.Join(root, path)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Sprintf("cannot read %s", path)
	}
	if rel, err := filepath.Rel(root, path); err == nil && !strings.HasPrefix(rel, "..") {
		st.File = rel
	}
	n := bytes.Count(data, []byte("\n"))
	if len(data) > 0 && data[len(data)-1] != '\n' {
		n++
	}
	if st.Lines == "" {
		return ""
	}
	for _, part := range strings.Split(st.Lines, ",") {
		m := rangeRe.FindStringSubmatch(strings.TrimSpace(part))
		if m == nil {
			return fmt.Sprintf("bad lines %q, want e.g. \"42\", \"10-20\" or \"10-20,31\"", st.Lines)
		}
		a, _ := strconv.Atoi(m[1])
		b := a
		if m[2] != "" {
			b, _ = strconv.Atoi(m[2])
		}
		if a < 1 || b < a || b > n {
			return fmt.Sprintf("lines %q out of range, %s has %d lines", part, filepath.Base(path), n)
		}
	}
	return ""
}
