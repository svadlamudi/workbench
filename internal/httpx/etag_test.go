package httpx

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTakesGzip(t *testing.T) {
	for _, tc := range []struct {
		header string
		want   bool
	}{
		{"", false},
		{"gzip", true},
		{"gzip, deflate, br, zstd", true},
		{"br, GZIP", true},
		{"gzip;q=0", false},
		{"gzip; q=0.5", true},
		{"*", true},
		{"deflate, br", false},
		{"identity", false},
	} {
		if got := TakesGzip(tc.header); got != tc.want {
			t.Errorf("TakesGzip(%q) = %v, want %v", tc.header, got, tc.want)
		}
	}
}

// A tagged answer of GzipMin bytes or more goes gzipped to a client that takes gzip; a smaller one,
// or one to a client that does not, goes as it is. Either way it reads the same, under the same tag.
func TestWriteJSONTaggedGzip(t *testing.T) {
	big := map[string]string{"text": strings.Repeat("x", GzipMin)}
	small := map[string]string{"text": "x"}
	for _, tc := range []struct {
		name     string
		v        any
		encoding string
		gzipped  bool
	}{
		{"big, gzip taken", big, "gzip, deflate, br", true},
		{"big, no Accept-Encoding", big, "", false},
		{"big, gzip refused", big, "gzip;q=0, br", false},
		{"small, gzip taken", small, "gzip", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			plain := httptest.NewRecorder()
			WriteJSONTagged(plain, httptest.NewRequest("GET", "/x", nil), tc.v)
			req := httptest.NewRequest("GET", "/x", nil)
			req.Header.Set("Accept-Encoding", tc.encoding)
			rec := httptest.NewRecorder()
			WriteJSONTagged(rec, req, tc.v)
			body := rec.Body.Bytes()
			if rec.Header().Get("Content-Encoding") == "gzip" {
				zr, err := gzip.NewReader(bytes.NewReader(body))
				if err != nil {
					t.Fatal(err)
				}
				if body, err = io.ReadAll(zr); err != nil {
					t.Fatal(err)
				}
			}
			got := []any{rec.Header().Get("Content-Encoding") == "gzip", rec.Header().Get("Vary"), rec.Header().Get("ETag") == plain.Header().Get("ETag"), bytes.Equal(body, plain.Body.Bytes())}
			want := []any{tc.gzipped, "Accept-Encoding", true, true}
			for i := range want {
				if got[i] != want[i] {
					t.Errorf("[gzipped, Vary, same tag, same JSON] = %v, want %v", got, want)
					break
				}
			}
		})
	}
}
