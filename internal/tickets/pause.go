//go:build darwin || linux

package tickets

import (
	"cmp"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/svadlamudi/workbench/internal/httpx"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
)

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerPause) }

// registerPause adds POST /api/tickets/pause where the ticket routes are.
func registerPause(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	mux.HandleFunc("POST /api/tickets/pause", func(w http.ResponseWriter, r *http.Request) {
		if err := terminal.TermCrossOrigin.Check(r); err != nil {
			httpx.HTTPErr(w, http.StatusForbidden, err)
			return
		}
		handlePause(s.Cfg.EffectiveTicketsDir(), w, r)
	})
}

// HoldPath is the file that asks a ticket's session to stop before its next step: the ticket workflow
// looks for it between steps and stops with "Paused by you".
func HoldPath(ledgerDir, key string) string { return filepath.Join(ledgerDir, key+".hold") }

// SetHold writes the ticket's hold file, or with on false removes it; removing none is no error.
func SetHold(ledgerDir, key string, on bool) error {
	if !keyspkg.TicketKeyRe.MatchString(key) || !keyspkg.SafeKey(key) {
		return fmt.Errorf("bad ticket key %q", key)
	}
	path := HoldPath(ledgerDir, key)
	if !on {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(ledgerDir, 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, []byte("Paused by you\n"), 0o644)
}

// Held reports whether the ticket's hold file is there.
func Held(ledgerDir, key string) bool {
	_, err := os.Stat(HoldPath(ledgerDir, key))
	return err == nil
}

// HeldKeys lists the tickets whose hold file is there, sorted; empty when none or the dir is unread.
func HeldKeys(ledgerDir string) []string {
	paths, _ := filepath.Glob(filepath.Join(ledgerDir, "*.hold"))
	keys := []string{}
	for _, p := range paths {
		if key := strings.TrimSuffix(filepath.Base(p), ".hold"); keyspkg.TicketKeyRe.MatchString(key) {
			keys = append(keys, key)
		}
	}
	return keys
}

// handlePause is POST /api/tickets/pause {key, on}: on writes <ledger dir>/<KEY>.hold, off removes it.
// It answers {key, held}.
func handlePause(ledgerDir string, w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	key := v.Get("key")
	on, err := strconv.ParseBool(cmp.Or(v.Get("on"), "true"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad on %q", v.Get("on")))
		return
	}
	if err := SetHold(ledgerDir, key, on); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	httpx.WriteJSON(w, map[string]any{"key": key, "held": Held(ledgerDir, key)})
}
