package server

import "net/http"

// AnswerHeaders add headers to every signed-in /api answer as it starts, so they tell what the
// request itself changed: the activity list's revision (X-WB-Activity) is one.
var AnswerHeaders []func(s *Server, h http.Header)

// stampAnswers wraps /api requests in a writer that adds stamps when the answer starts.
func stampAnswers(s *Server, stamps []func(*Server, http.Header), next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(stamps) == 0 || len(r.URL.Path) < 5 || r.URL.Path[:5] != "/api/" {
			next.ServeHTTP(w, r)
			return
		}
		sw := &stampWriter{ResponseWriter: w, s: s, stamps: stamps}
		next.ServeHTTP(sw, r)
		sw.stamp() // a handler that wrote nothing: its empty 200 carries them too
	})
}

// stampWriter adds the headers once, at the first WriteHeader, Write or Flush. Unwrap lets
// http.ResponseController reach the connection (a WebSocket's Hijack, a stream's Flush).
type stampWriter struct {
	http.ResponseWriter
	s       *Server
	stamps  []func(*Server, http.Header)
	stamped bool
}

func (w *stampWriter) stamp() {
	if w.stamped {
		return
	}
	w.stamped = true
	for _, f := range w.stamps {
		f(w.s, w.Header())
	}
}

func (w *stampWriter) WriteHeader(code int) {
	w.stamp()
	w.ResponseWriter.WriteHeader(code)
}

func (w *stampWriter) Write(b []byte) (int, error) {
	w.stamp()
	return w.ResponseWriter.Write(b)
}

func (w *stampWriter) Flush() {
	w.stamp()
	_ = http.NewResponseController(w.ResponseWriter).Flush()
}

func (w *stampWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
