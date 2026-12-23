package activity

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"testing"

	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// RevHeader carries the list's revision on every /api answer: a tab that sees it change reads the
// list once.
const RevHeader = "X-WB-Activity"

// LoadHook is what a kind does to its records kept over a restart; false forgets the record.
type LoadHook func(r *Record, kept **Request) (keep bool)

// Hook answers a route for a record of its kind (retry, stop): it writes the whole answer.
type Hook func(w http.ResponseWriter, req *http.Request, r Record)

// OnLoad sets kind's load hook. Kinds set their hooks in their route registrars, before Start.
func (a *Activity) OnLoad(kind string, f LoadHook) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.mustNotHaveStarted("OnLoad")
	a.onLoad[kind] = f
}

// OnRetry sets kind's answer to POST /api/activity/{id}/retry.
func (a *Activity) OnRetry(kind string, f Hook) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.mustNotHaveStarted("OnRetry")
	a.onRetry[kind] = f
}

// OnStop sets kind's answer to POST /api/activity/{id}/stop.
func (a *Activity) OnStop(kind string, f Hook) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.mustNotHaveStarted("OnStop")
	a.onStop[kind] = f
}

// MakeStore, when set, makes each server's store instead of the default: tests set it before they
// build the server, and put it back after (so such tests do not run in parallel).
var MakeStore func(s *serverpkg.Server) *Activity

// File is where a server's store keeps its list: main sets it (activity.json in the data folder).
// Unset, and always under go test, the store keeps its list in memory: a test that runs the real
// registrars never reads or writes the owner's list.
var File string

// fileOf is the file Of's stores keep their list in: File, never under go test.
func fileOf() string {
	if testing.Testing() {
		return ""
	}
	return File
}

var stores serverpkg.PerServer // *serverpkg.Server → *Activity

// Of is the server's store, made at its first use.
func Of(s *serverpkg.Server) *Activity {
	if a, ok := stores.Load(s); ok {
		return a.(*Activity)
	}
	var a *Activity
	if MakeStore != nil {
		a = MakeStore(s)
	} else {
		a = New(Options{File: fileOf()})
	}
	got, _ := stores.LoadOrStore(s, a)
	return got.(*Activity)
}

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerStore)
	serverpkg.FeatureStarters = append(serverpkg.FeatureStarters, startStore)
	serverpkg.AnswerHeaders = append(serverpkg.AnswerHeaders, func(s *serverpkg.Server, h http.Header) {
		if a, ok := stores.Load(s); ok {
			h.Set(RevHeader, strconv.FormatInt(a.(*Activity).Rev(), 10))
		}
	})
}

// startStore loads the store once every registrar has set its hooks.
func startStore(s *serverpkg.Server) {
	if err := Of(s).Start(); err != nil {
		slog.Warn("activity: cannot read the list; it starts empty", "error", err)
	}
}

func registerStore(s *serverpkg.Server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/activity", func(w http.ResponseWriter, r *http.Request) {
		a := Of(s)
		rev, now, records := a.List()
		if r.URL.Query().Get("rev") == strconv.FormatInt(rev, 10) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		httpx.WriteJSON(w, map[string]any{"rev": rev, "now": now, "records": records})
	})
	mux.HandleFunc("POST /api/activity/seen", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			IDs []string `json:"ids"`
			Key string   `json:"key"`
		}
		if !decode(w, r, &in) {
			return
		}
		a := Of(s)
		if len(in.IDs) == 0 && in.Key == "" {
			failJSON(w, http.StatusBadRequest, errors.New("say which: ids or a key"))
			return
		}
		seen := a.seen(in.IDs, in.Key)
		httpx.WriteJSON(w, map[string]any{"rev": a.Rev(), "now": a.Now().UnixMilli(), "seen": nonNil(seen)})
	})
	mux.HandleFunc("POST /api/activity/forget", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			IDs []string `json:"ids"`
		}
		if !decode(w, r, &in) {
			return
		}
		a := Of(s)
		forgot, kept := a.forget(in.IDs)
		httpx.WriteJSON(w, map[string]any{"rev": a.Rev(), "now": a.Now().UnixMilli(), "forgot": nonNil(forgot), "kept": nonNil(kept)})
	})
	mux.HandleFunc("POST /api/activity/{id}/retry", func(w http.ResponseWriter, r *http.Request) { Of(s).dispatch(w, r, "retry") })
	mux.HandleFunc("POST /api/activity/{id}/stop", func(w http.ResponseWriter, r *http.Request) { Of(s).dispatch(w, r, "stop") })
}

// dispatch hands a record's route to its kind: 404 for no record, 409 for a kind without the hook.
func (a *Activity) dispatch(w http.ResponseWriter, req *http.Request, route string) {
	r, _, ok := a.Get(req.PathValue("id"))
	if !ok {
		failJSON(w, http.StatusNotFound, errGone)
		return
	}
	if p := a.sourceOf(r.ID); p != nil {
		p.serve(w, req, r, route)
		return
	}
	a.mu.Lock()
	hooks, verb := a.onRetry, "tried again"
	if route == "stop" {
		hooks, verb = a.onStop, "stopped"
	}
	f := hooks[r.Kind]
	a.mu.Unlock()
	if f == nil {
		failJSON(w, http.StatusConflict, fmt.Errorf("a %s is not %s", r.Kind, verb))
		return
	}
	f(w, req, r)
}

func nonNil(ids []string) []string {
	if ids == nil {
		return []string{}
	}
	return ids
}

// failJSON is every activity route's error: {"error": …}.
func failJSON(w http.ResponseWriter, code int, err error) {
	if code >= 500 {
		slog.Warn("request failed", "code", code, "error", err)
	}
	httpx.WriteJSONAs(w, code, map[string]string{"error": err.Error()})
}

// decode reads a JSON body: a kept request's CommitMax and room for the rest.
func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, CommitMax+64<<10)).Decode(v)
	var tooBig *http.MaxBytesError
	switch {
	case errors.As(err, &tooBig):
		failJSON(w, http.StatusRequestEntityTooLarge, errTooBig)
	case err != nil:
		failJSON(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
	default:
		return true
	}
	return false
}
