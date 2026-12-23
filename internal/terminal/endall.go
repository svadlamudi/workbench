package terminal

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"

	"github.com/svadlamudi/workbench/internal/httpx"
)

// maxEnd is the most sessions one End several ends: far more than a workspace runs.
const maxEnd = 64

// endRequest is what End several sends: the sessions to end, by name.
type endRequest struct {
	Names []string `json:"names"`
}

// endedSession is how one session went: gone when it had ended already (done, as an end of it is),
// else error when it could not be ended.
type endedSession struct {
	Name  string `json:"name"`
	Gone  bool   `json:"gone,omitempty"`
	Error string `json:"error,omitempty"`
}

// endAnswer is how End several went: each session's answer, in the order asked, and, when one was
// not ended, how many were and why the others were not (endError).
type endAnswer struct {
	Sessions []endedSession `json:"sessions,omitempty"`
	Error    string         `json:"error,omitempty"`
}

// handleEnd is POST /api/sessions/end, End several as one request (a hold's): it checks the whole
// request first, refusing it whole (400, its error in words): a JSON object of 1 to maxEnd session names, each one
// Workbench accepts, none twice. Then it ends each in turn, as DELETE /api/sessions does one, going on
// past one that fails; one ended already counts as done. 200 when every one is ended, else 500 with
// the error in words.
func (tm *Terminals) handleEnd(w http.ResponseWriter, r *http.Request) {
	names, err := endNames(w, r)
	if err != nil {
		httpx.WriteJSONAs(w, http.StatusBadRequest, endAnswer{Error: err.Error()})
		return
	}
	answer, code := endAnswer{Sessions: make([]endedSession, len(names))}, http.StatusOK
	var failed []endFailed
	for i, name := range names {
		answer.Sessions[i].Name = name
		switch err := tm.KillSession(name); {
		case errors.Is(err, ErrNoSession):
			answer.Sessions[i].Gone = true
		case err != nil:
			answer.Sessions[i].Error = err.Error()
			code = http.StatusInternalServerError
			failed = append(failed, endFailed{name, err.Error()})
		}
	}
	if len(failed) > 0 {
		answer.Error = endError(len(names), failed)
	}
	httpx.WriteJSONAs(w, code, answer)
}

// endNames reads and checks End several's request.
func endNames(w http.ResponseWriter, r *http.Request) ([]string, error) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil {
		return nil, errors.New("the request is too big")
	}
	var req endRequest
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil || dec.More() {
		return nil, errors.New(`send {"names": [...]}: the sessions to end`)
	}
	if len(req.Names) == 0 || len(req.Names) > maxEnd {
		return nil, fmt.Errorf("name 1 to %d sessions", maxEnd)
	}
	for i, name := range req.Names {
		if !SessionNameRe.MatchString(name) {
			return nil, fmt.Errorf("%q is not a session name", name)
		}
		if slices.Contains(req.Names[:i], name) {
			return nil, fmt.Errorf("%s is named twice", name)
		}
	}
	return req.Names, nil
}

type endFailed struct{ name, why string }

// endError is a partial End several in words, after its hold's lead "Not all ended": how many were
// ended, then each one left with why, "1 of 3 ended · cb-sh-2: <why>"; with none ended for one reason
// alike, that reason alone, "0 of 3 ended · <why>". One session's (lead "Not ended") is its why alone.
func endError(of int, failed []endFailed) string {
	if of == 1 {
		return failed[0].why
	}
	head := fmt.Sprintf("%d of %d ended", of-len(failed), of)
	if len(failed) == of && !slices.ContainsFunc(failed, func(f endFailed) bool { return f.why != failed[0].why }) {
		return head + " · " + failed[0].why
	}
	parts := []string{head}
	for _, f := range failed {
		parts = append(parts, f.name+": "+f.why)
	}
	return strings.Join(parts, " · ")
}
