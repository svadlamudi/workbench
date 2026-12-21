// Package memo keeps answers that cost a server read (git, GitHub, the ledger) by key: one read per
// key however many ask at once, and its answer reused while it holds.
package memo

import (
	"sync"
	"time"
)

// Memo keeps answers by key. Do runs a key's read once however many ask at once (single flight)
// and keeps its answer for TTL (0: as long as the key, which then names what the answer depends
// on; below 0: not at all, the callers of a moment sharing the read alone), at most Max answers (0:
// no bound), the oldest going first. A read that fails is not kept.
type Memo[V any] struct {
	TTL time.Duration
	Max int
	Now func() time.Time // the clock, time.Now when nil

	mu     sync.Mutex
	m      map[string]*entry[V]
	joined func(key string) // told as a caller starts waiting on a read out (the tests)
}

type entry[V any] struct {
	done chan struct{}
	v    V
	err  error
	at   time.Time // when the read ended
}

func (m *Memo[V]) now() time.Time {
	if m.Now != nil {
		return m.Now()
	}
	return time.Now()
}

// Do answers key: the kept answer while it holds, else the read out for it, else read starts one.
func (m *Memo[V]) Do(key string, read func() (V, error)) (V, error) {
	m.mu.Lock()
	if m.m == nil {
		m.m = map[string]*entry[V]{}
	}
	if e := m.m[key]; e != nil {
		select {
		case <-e.done:
			if m.TTL == 0 || m.now().Sub(e.at) < m.TTL {
				m.mu.Unlock()
				return e.v, e.err
			}
		default:
			m.mu.Unlock()
			if m.joined != nil {
				m.joined(key)
			}
			<-e.done
			return e.v, e.err
		}
	}
	e := &entry[V]{done: make(chan struct{})}
	m.m[key] = e
	m.mu.Unlock()

	e.v, e.err = read()
	m.mu.Lock()
	e.at = m.now()
	if (e.err != nil || m.TTL < 0) && m.m[key] == e {
		delete(m.m, key)
	}
	m.evict()
	m.mu.Unlock()
	close(e.done)
	return e.v, e.err
}

// evict drops answers past TTL, then the oldest past Max; reads still out stay. m.mu is held.
func (m *Memo[V]) evict() {
	now := m.now()
	ended := func(e *entry[V]) bool { return !e.at.IsZero() }
	for k, e := range m.m {
		if ended(e) && m.TTL > 0 && now.Sub(e.at) >= m.TTL {
			delete(m.m, k)
		}
	}
	for m.Max > 0 && len(m.m) > m.Max {
		oldest, at := "", time.Time{}
		for k, e := range m.m {
			if ended(e) && (oldest == "" || e.at.Before(at)) {
				oldest, at = k, e.at
			}
		}
		if oldest == "" {
			return
		}
		delete(m.m, oldest)
	}
}

// Forget drops the answers whose key drop names, so that the next Do reads again; a read out
// finishes for those waiting on it.
func (m *Memo[V]) Forget(drop func(key string) bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k := range m.m {
		if drop(k) {
			delete(m.m, k)
		}
	}
}

// Len is how many answers are kept or out.
func (m *Memo[V]) Len() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.m)
}
