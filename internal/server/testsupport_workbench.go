package server

import (
	configpkg "github.com/svadlamudi/workbench/internal/config"
)

func ServerWith(cfg *configpkg.Config) *Server {
	return &Server{Cfg: cfg, Projects: map[string]*Project{}}
}
