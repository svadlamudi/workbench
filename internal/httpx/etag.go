package httpx

import (
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// WriteJSONTagged writes v as JSON under an ETag naming that JSON. A request whose If-None-Match
// names the tag gets 304 with no body, and keeps the answer it has. The answer stays no-store, so a
// client sends If-None-Match itself, and sees the 304.
func WriteJSONTagged(w http.ResponseWriter, r *http.Request, v any) {
	writeTagged(w, r, v, nil)
}

// WriteJSONTaggedAs is WriteJSONTagged with the tag naming the JSON of same instead: v less what
// changes on every read without changing what it says, such as when it was built.
func WriteJSONTaggedAs(w http.ResponseWriter, r *http.Request, v, same any) {
	writeTagged(w, r, same, func() ([]byte, error) { return json.Marshal(v) })
}

// writeTagged tags the JSON of same and writes it, or what body makes when not nil.
func writeTagged(w http.ResponseWriter, r *http.Request, same any, body func() ([]byte, error)) {
	out, err := json.Marshal(same)
	if err != nil {
		HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	sum := sha256.Sum256(out)
	tag := `"` + hex.EncodeToString(sum[:16]) + `"`
	w.Header().Set("ETag", tag)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Add("Vary", "Accept-Encoding")
	if TagMatches(r.Header.Get("If-None-Match"), tag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if body != nil {
		if out, err = body(); err != nil {
			HTTPErr(w, http.StatusInternalServerError, err)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	writeZipped(w, r, append(out, '\n'))
}

// GzipMin is the size from which a tagged answer goes gzipped to a client that takes gzip: the polls
// that send hundreds of KB (the dashboard's), where a smaller one is not worth the compressing.
const GzipMin = 8 << 10

var gzipWriters = sync.Pool{New: func() any { w, _ := gzip.NewWriterLevel(nil, gzip.BestSpeed); return w }}

// writeZipped writes body, gzipped when it is GzipMin or more and the request's Accept-Encoding takes gzip.
func writeZipped(w http.ResponseWriter, r *http.Request, body []byte) {
	if len(body) < GzipMin || !TakesGzip(r.Header.Get("Accept-Encoding")) {
		_, _ = w.Write(body)
		return
	}
	w.Header().Set("Content-Encoding", "gzip")
	zw := gzipWriters.Get().(*gzip.Writer)
	defer gzipWriters.Put(zw)
	zw.Reset(w)
	_, _ = zw.Write(body)
	_ = zw.Close()
}

// TakesGzip reports whether an Accept-Encoding header takes gzip: named, or "*", and not at q=0.
func TakesGzip(header string) bool {
	for _, part := range strings.Split(header, ",") {
		name, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		if name = strings.ToLower(strings.TrimSpace(name)); name != "gzip" && name != "*" {
			continue
		}
		q := 1.0
		if v, ok := strings.CutPrefix(strings.TrimSpace(params), "q="); ok {
			if f, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil {
				q = f
			}
		}
		return q > 0
	}
	return false
}

// TagMatches reports whether an If-None-Match header names tag, weak or strong, or is "*".
func TagMatches(header, tag string) bool {
	for _, t := range strings.Split(header, ",") {
		t = strings.TrimPrefix(strings.TrimSpace(t), "W/")
		if t == tag || t == "*" {
			return true
		}
	}
	return false
}
