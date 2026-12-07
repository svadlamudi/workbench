package envs

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"

	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
)

// The bounds of a logins file.
const (
	maxCredsFile = 64 << 10
	maxLogins    = 16
)

// Login is one login of an env, as its tool's logins file holds it.
type Login struct {
	Label    string `json:"label"`
	User     string `json:"user"`
	Password string `json:"password"`
	URL      string `json:"url,omitempty"`
}

// The keys a logins file's entry may name each part by, the first found counting.
var (
	labelKeys    = []string{"label", "role", "name"}
	userKeys     = []string{"user", "username", "email", "login"}
	passwordKeys = []string{"password", "pass", "secret"}
	urlKeys      = []string{"url", "login_url", "loginUrl", "console_url", "consoleUrl"}
)

// errNoLogins is a logins file not there yet: its tool writes it once it has the logins.
var errNoLogins = errors.New("not there yet")

func (st *Store) handleCreds(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ws, err := st.workspace(r.URL.Query().Get("workspace"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	name := r.URL.Query().Get("name")
	st.mu.Lock()
	v, err := st.read(ws)
	st.mu.Unlock()
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	i := slices.IndexFunc(v.Envs, func(e Env) bool { return e.Name == name })
	switch {
	case i < 0:
		httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("the workspace has no env %q", name))
		return
	case v.Envs[i].CredsFile == "":
		httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("env %q names no logins file", name))
		return
	}
	file := v.Envs[i].CredsFile
	logins, err := ReadLogins(file, configDir(st.S.Cfg))
	switch {
	case errors.Is(err, errNoLogins):
		httpx.WriteJSON(w, map[string]any{"file": fsx.TildePath(file), "logins": []Login{}, "missing": true})
	case err != nil:
		httpx.HTTPErr(w, http.StatusUnprocessableEntity, err)
	default:
		httpx.WriteJSON(w, map[string]any{"file": fsx.TildePath(file), "logins": logins})
	}
}

// ReadLogins reads the logins of the file at path: a regular file of the user's own that no one
// else may read (not a link), outside Workbench's own config dir, of 64 KiB at most, holding a JSON
// array of logins or an object whose logins key holds one. Each login's label, user, password and
// URL are taken from the keys a tool names them by (role, email, console_url, …), anything else
// left out; one without a user and a password is skipped. A file missing is errNoLogins.
func ReadLogins(path, configDir string) ([]Login, error) {
	info, err := os.Lstat(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return nil, errNoLogins
	case err != nil:
		return nil, err
	case !info.Mode().IsRegular():
		return nil, fmt.Errorf("%s is not a regular file", path)
	case info.Size() > maxCredsFile:
		return nil, fmt.Errorf("%s is more than %d bytes", path, maxCredsFile)
	case info.Mode().Perm()&0o077 != 0:
		return nil, fmt.Errorf("%s may be read by others (mode %04o): its tool keeps logins 0600", path, info.Mode().Perm())
	case !ownFile(info):
		return nil, fmt.Errorf("%s is not yours", path)
	case configDir != "" && fsx.PathInside(configDir, path):
		return nil, fmt.Errorf("%s is Workbench's own", path)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var entries []map[string]any
	if err := json.Unmarshal(data, &entries); err != nil {
		var wrapped struct {
			Logins []map[string]any `json:"logins"`
		}
		if json.Unmarshal(data, &wrapped) != nil || wrapped.Logins == nil {
			return nil, fmt.Errorf("%s holds no logins: a JSON array of them, or an object of logins", path)
		}
		entries = wrapped.Logins
	}
	out := []Login{}
	for _, e := range entries {
		l := Login{Label: pick(e, labelKeys), User: pick(e, userKeys), Password: pick(e, passwordKeys), URL: pick(e, urlKeys)}
		if l.User == "" || l.Password == "" {
			continue
		}
		if u, err := url.Parse(l.URL); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			l.URL = ""
		}
		out = append(out, l)
		if len(out) == maxLogins {
			break
		}
	}
	return out, nil
}

// pick is e's first string of keys, trimmed and cut to one line of maxShort bytes.
func pick(e map[string]any, keys []string) string {
	for _, k := range keys {
		if s, ok := e[k].(string); ok && strings.TrimSpace(s) != "" {
			s = strings.TrimSpace(s)
			if i := strings.IndexAny(s, "\r\n"); i >= 0 {
				s = s[:i]
			}
			if len(s) > maxShort*2 {
				s = s[:maxShort*2]
			}
			return s
		}
	}
	return ""
}
