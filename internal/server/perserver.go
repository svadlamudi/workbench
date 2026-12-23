package server

import "sync"

// PerServer is one feature's state for each server. The state is kept on the server itself, keyed
// by the PerServer, so it goes when the server does: a test's server, once its test let it go. A
// package's map keyed by the server would keep every server, with its routes and all its features'
// state, for the life of the process (each count of a go test then runs on a bigger heap).
type PerServer struct{ _ byte } // not zero-sized: each PerServer has an address of its own

// nilState holds what a nil server is given, as a map keyed by the server held it.
var nilState sync.Map

func (p *PerServer) state(s *Server) *sync.Map {
	if s == nil {
		return &nilState
	}
	return &s.features
}

func (p *PerServer) Load(s *Server) (any, bool) { return p.state(s).Load(p) }

func (p *PerServer) Store(s *Server, v any) { p.state(s).Store(p, v) }

func (p *PerServer) LoadOrStore(s *Server, v any) (any, bool) { return p.state(s).LoadOrStore(p, v) }

func (p *PerServer) Delete(s *Server) { p.state(s).Delete(p) }
