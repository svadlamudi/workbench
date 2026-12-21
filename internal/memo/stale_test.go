package memo

import (
	"errors"
	"testing"
)

// staleStep is one call of a Stale case: Get with stale or not, Fresh, or Forget, whether its read
// fails, and the answer, its staleness and the read count expected after the refreshes behind it
// ended (Wait).
type staleStep struct {
	key       string
	stale     bool
	fresh     bool
	forget    bool
	fail      bool
	want      int // the answer: the read count when it ran; -1 for an error
	wantStale bool
	reads     int
}

func TestStaleAnswersAtOnceAndRefreshes(t *testing.T) {
	cases := []struct {
		name  string
		max   int
		steps []staleStep
	}{
		{"nothing kept: stale reads and waits", 0, []staleStep{
			{key: "a", stale: true, want: 1, reads: 1},
		}},
		{"kept: stale answers it and refreshes behind", 0, []staleStep{
			{key: "a", want: 1, reads: 1},
			{key: "a", stale: true, want: 1, wantStale: true, reads: 2},
			{key: "a", stale: true, want: 2, wantStale: true, reads: 3},
		}},
		{"not stale: reads anew", 0, []staleStep{
			{key: "a", want: 1, reads: 1},
			{key: "a", want: 2, reads: 2},
		}},
		{"fresh reads and keeps", 0, []staleStep{
			{key: "a", stale: true, want: 1, reads: 1},
			{key: "a", fresh: true, want: 2, reads: 2},
			{key: "a", stale: true, want: 2, wantStale: true, reads: 3},
		}},
		{"a failed read keeps the last answer", 0, []staleStep{
			{key: "a", want: 1, reads: 1},
			{key: "a", fail: true, want: -1, reads: 2},
			{key: "a", stale: true, want: 1, wantStale: true, reads: 3},
		}},
		{"forget: stale reads and waits again", 0, []staleStep{
			{key: "a", want: 1, reads: 1},
			{key: "a", forget: true},
			{key: "a", stale: true, want: 2, reads: 2},
		}},
		{"past Max the oldest goes", 1, []staleStep{
			{key: "a", want: 1, reads: 1},
			{key: "b", want: 2, reads: 2},
			{key: "a", stale: true, want: 3, reads: 3},
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s := &Stale[int]{Max: c.max}
			reads, fail := 0, false
			read := func() (int, error) {
				reads++
				if fail {
					return 0, errors.New("broken")
				}
				return reads, nil
			}
			for i, st := range c.steps {
				if st.forget {
					s.Forget(st.key)
					continue
				}
				fail = st.fail
				var got int
				var stale bool
				var err error
				if st.fresh {
					got, err = s.Fresh(st.key, read)
				} else {
					got, stale, err = s.Get(st.key, st.stale, read)
				}
				s.Wait()
				fail = false
				if err != nil {
					got = -1
				}
				if got != st.want || stale != st.wantStale || reads != st.reads {
					t.Errorf("step %d: got %d stale %v with %d reads, want %d stale %v with %d reads", i, got, stale, reads, st.want, st.wantStale, st.reads)
				}
			}
		})
	}
}

// A read that started before Forget, ending after it, keeps nothing: the next stale Get reads anew.
func TestStaleForgetFencesOffAReadOut(t *testing.T) {
	s := &Stale[string]{}
	if _, _, err := s.Get("a", false, func() (string, error) { return "before", nil }); err != nil {
		t.Fatal(err)
	}
	release, started := make(chan struct{}), make(chan struct{})
	if got, stale, _ := s.Get("a", true, func() (string, error) { close(started); <-release; return "old read", nil }); got != "before" || !stale {
		t.Fatalf("stale Get = %q %v, want the kept answer, stale", got, stale)
	}
	<-started
	s.Forget("a")
	close(release)
	s.Wait()
	got, stale, _ := s.Get("a", true, func() (string, error) { return "after", nil })
	if got != "after" || stale {
		t.Errorf("after Forget: %q stale %v, want a new read's answer", got, stale)
	}
}

// A read that started before a later one and ended after it keeps nothing over its answer.
func TestStaleKeepsTheLaterRead(t *testing.T) {
	s := &Stale[string]{}
	if _, _, err := s.Get("a", false, func() (string, error) { return "first", nil }); err != nil {
		t.Fatal(err)
	}
	release, started := make(chan struct{}), make(chan struct{})
	s.Get("a", true, func() (string, error) { close(started); <-release; return "slow refresh", nil })
	<-started
	if got, _ := s.Fresh("a", func() (string, error) { return "fresh", nil }); got != "fresh" {
		t.Fatalf("Fresh = %q", got)
	}
	close(release)
	s.Wait()
	if got, _, _ := s.Get("a", true, func() (string, error) { return "next", nil }); got != "fresh" {
		t.Errorf("kept %q, want the later read's answer", got)
	}
	s.Wait()
}
