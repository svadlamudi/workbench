package server

import (
	"fmt"
	"net/http"

	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/writes"
)

// Handler wraps the routes in the checks every request passes, outermost first. Every answer forbids
// framing, the Host check also covers the login page and form, and CrossOriginProtection runs
// before auth so it also covers POST /login.
func (s *Server) Handler(mux *http.ServeMux) http.Handler {
	return noFraming(s.stampBuild(s.hostGuard(http.NewCrossOriginProtection().Handler(s.Auth(stampAnswers(s, AnswerHeaders, writes.SampleGuard(s.SampleNames, mux)))))))
}

// noFraming forbids other pages to frame Workbench's. The session cookie goes along with requests
// from other ports of this host, so a page there could otherwise show the logged-in app in a frame
// and trick clicks into it.
func noFraming(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Frame-Options", "DENY")
		h.Add("Content-Security-Policy", "frame-ancestors 'none'")
		next.ServeHTTP(w, r)
	})
}

// hostGuard answers 421 to a request addressed to a name the server doesn't answer to, so a
// DNS-rebinding page can neither use the API nor try passwords under its own origin.
func (s *Server) hostGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.allowedHost(r.Host) {
			httpx.HTTPErr(w, http.StatusMisdirectedRequest, fmt.Errorf("unknown host %q; add it to hosts in the config", r.Host))
			return
		}
		next.ServeHTTP(w, r)
	})
}
