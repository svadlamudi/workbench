package server

import (
	"net/http"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
)

func NewTestServer(t *testing.T) (*Server, *http.ServeMux, string) {
	t.Helper()
	root := t.TempDir()
	s := &Server{Cfg: &configpkg.Config{}, Projects: map[string]*Project{}}
	s.Projects["p"] = NewProject(&configpkg.ProjectConfig{ID: "p", Name: "p", Path: root}, s)
	mux := http.NewServeMux()
	s.Routes(mux, http.NotFoundHandler())
	return s, mux, root
}
