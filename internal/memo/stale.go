package memo

import "sync"

// Stale keeps the last answer of each key, so that a caller who takes a stale answer gets it at once
// while a read refreshes it behind (stale-while-revalidate). Reads are single flight: a caller who
// does not take a stale answer joins the read out, else starts one. At most Max keys are kept (0: no
// bound), the oldest going first; a read that fails keeps the last answer.
type Stale[V any] struct {
	Max int

	reads  Memo[V] // the reads out, joined only (TTL -1, set once)
	once   sync.Once
	mu     sync.Mutex
	last   map[string]kept[V]
	order  []string          // the keys of last, the oldest answer first
	reads0 uint64            // reads started
	forgot map[string]uint64 // by key, the reads started when Forget dropped it, which keep nothing
	wg     sync.WaitGroup
}

// kept is a key's last answer and when its read started (Stale.reads0 then), so that a read that
// started earlier and ended later keeps nothing over it.
type kept[V any] struct {
	v     V
	start uint64
}

// Get answers key: with stale and an answer kept, that answer, true, while a read refreshes it unless
// one is out; else the answer of the read out, or of one started now.
func (s *Stale[V]) Get(key string, stale bool, read func() (V, error)) (V, bool, error) {
	if stale {
		s.mu.Lock()
		k, ok := s.last[key]
		s.mu.Unlock()
		if ok {
			s.wg.Go(func() { _, _ = s.do(key, read) })
			return k.v, true, nil
		}
	}
	v, err := s.do(key, read)
	return v, false, err
}

// Fresh reads key now, neither answering what is kept nor joining a read out, and keeps the answer.
func (s *Stale[V]) Fresh(key string, read func() (V, error)) (V, error) { return s.read(key, read) }

// do runs or joins key's read, keeping its answer.
func (s *Stale[V]) do(key string, read func() (V, error)) (V, error) {
	s.once.Do(func() { s.reads.TTL = -1 })
	return s.reads.Do(key, func() (V, error) { return s.read(key, read) })
}

// read runs read and keeps its answer unless a read that started later kept one first.
func (s *Stale[V]) read(key string, read func() (V, error)) (V, error) {
	s.mu.Lock()
	s.reads0++
	start := s.reads0
	s.mu.Unlock()
	v, err := read()
	if err == nil {
		s.keep(key, v, start)
	}
	return v, err
}

func (s *Stale[V]) keep(key string, v V, start uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.last == nil {
		s.last = map[string]kept[V]{}
	}
	if start <= s.forgot[key] {
		return
	}
	delete(s.forgot, key)
	if k, ok := s.last[key]; ok {
		if k.start > start {
			return
		}
		for i, k := range s.order {
			if k == key {
				s.order = append(s.order[:i], s.order[i+1:]...)
				break
			}
		}
	}
	s.last[key] = kept[V]{v: v, start: start}
	s.order = append(s.order, key)
	for s.Max > 0 && len(s.order) > s.Max {
		delete(s.last, s.order[0])
		s.order = s.order[1:]
	}
}

// Forget drops key's answer, so that the next Get reads again whatever it takes, joining no read
// that started before; such a read keeps nothing.
func (s *Stale[V]) Forget(key string) {
	s.reads.Forget(func(k string) bool { return k == key })
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.forgot == nil {
		s.forgot = map[string]uint64{}
	}
	s.forgot[key] = s.reads0
	if _, ok := s.last[key]; !ok {
		return
	}
	delete(s.last, key)
	for i, k := range s.order {
		if k == key {
			s.order = append(s.order[:i], s.order[i+1:]...)
			break
		}
	}
}

// Wait returns once the refreshes started behind stale answers ended.
func (s *Stale[V]) Wait() { s.wg.Wait() }
