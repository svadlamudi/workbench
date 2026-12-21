package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
)

// POST /api/perf/switch takes the page's record of one workspace switch (web/switchperf.js, sent
// by navigator.sendBeacon as it settles), one JSON object, and appends it as one line to
// perf/switches.jsonl in Workbench's data folder. Once the file would pass perfLogMax it moves to
// switches.jsonl.1 (the one before goes) and a new one starts.

const perfLineMax = 64 << 10

// perfLogMax is the size a switches.jsonl grows to before it starts over; tests lower it.
var perfLogMax int64 = 5 << 20

var perfMu sync.Mutex

// PerfCrossOrigin refuses cross-origin requests: another site's page must not write the log.
var PerfCrossOrigin = http.NewCrossOriginProtection()

func init() {
	RouteRegistrars = append(RouteRegistrars, registerPerf)
}

func registerPerf(_ *Server, mux *http.ServeMux) {
	mux.HandleFunc("POST /api/perf/switch", handlePerfSwitch)
}

// PerfLog is the file the switch records go to.
func PerfLog() string {
	return filepath.Join(configpkg.DataDir(), "perf", "switches.jsonl")
}

func handlePerfSwitch(w http.ResponseWriter, r *http.Request) {
	if err := PerfCrossOrigin.Check(r); err != nil {
		httpx.HTTPErr(w, http.StatusForbidden, err)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, perfLineMax))
	if err != nil {
		httpx.HTTPErr(w, http.StatusRequestEntityTooLarge, errors.New("a switch record is at most 64 KiB"))
		return
	}
	var rec map[string]any
	if err := json.Unmarshal(body, &rec); err != nil || rec == nil {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("a switch record is one JSON object"))
		return
	}
	var line bytes.Buffer
	if err := json.Compact(&line, body); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if err := appendPerfLine(PerfLog(), line.Bytes()); err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// appendPerfLine appends line and a newline to path, moving path to path.1 first when the line
// would take it past perfLogMax.
func appendPerfLine(path string, line []byte) error {
	perfMu.Lock()
	defer perfMu.Unlock()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if st, err := os.Stat(path); err == nil && st.Size() > 0 && st.Size()+int64(len(line))+1 > perfLogMax {
		if err := os.Rename(path, path+".1"); err != nil {
			return err
		}
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(append(line, '\n'))
	return errors.Join(err, f.Close())
}
