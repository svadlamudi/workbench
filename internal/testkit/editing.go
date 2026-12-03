package testkit

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
)

// EditReq sends an API request with the parameters in the URL (project p unless q names one).
func EditReq(mux *http.ServeMux, method, api string, q url.Values, body, contentType string) *httptest.ResponseRecorder {
	if !q.Has("project") {
		q.Set("project", "p")
	}
	req := httptest.NewRequest(method, "/api/"+api+"?"+q.Encode(), strings.NewReader(body))
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

const PlainUTF8 = "text/plain;charset=UTF-8" // what fetch sends with a string body

// EditPut saves content to path with the given base; extra holds more parameters as name, value pairs.
func EditPut(mux *http.ServeMux, path, base, content string, extra ...string) *httptest.ResponseRecorder {
	q := url.Values{"path": {path}, "base": {base}}
	for i := 0; i+1 < len(extra); i += 2 {
		q.Set(extra[i], extra[i+1])
	}
	return EditReq(mux, "PUT", "file", q, content, PlainUTF8)
}
