package memo

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// step is one Do of a case: the key asked, the clock moved first, whether its read fails, and the
// answer and read count expected after it.
type step struct {
	key     string
	advance time.Duration
	fail    bool
	want    int // the answer: the read count when it ran; -1 for an error
	reads   int // reads so far
}

func TestMemoKeepsAndDrops(t *testing.T) {
	cases := []struct {
		name  string
		ttl   time.Duration
		max   int
		steps []step
	}{
		{"kept while it holds", time.Minute, 0, []step{
			{key: "a", want: 1, reads: 1},
			{key: "a", advance: 30 * time.Second, want: 1, reads: 1},
		}},
		{"read again once past TTL", time.Minute, 0, []step{
			{key: "a", want: 1, reads: 1},
			{key: "a", advance: time.Minute, want: 2, reads: 2},
		}},
		{"no TTL: kept as long as the key", 0, 0, []step{
			{key: "a", want: 1, reads: 1},
			{key: "a", advance: 24 * time.Hour, want: 1, reads: 1},
		}},
		{"below 0: joined, never kept", -1, 0, []step{
			{key: "a", want: 1, reads: 1},
			{key: "a", want: 2, reads: 2},
		}},
		{"a failed read is not kept", time.Minute, 0, []step{
			{key: "a", fail: true, want: -1, reads: 1},
			{key: "a", want: 2, reads: 2},
		}},
		{"keys apart", time.Minute, 0, []step{
			{key: "a", want: 1, reads: 1},
			{key: "b", want: 2, reads: 2},
			{key: "a", want: 1, reads: 2},
		}},
		{"past Max the oldest goes", 0, 2, []step{
			{key: "a", want: 1, reads: 1},
			{key: "b", advance: time.Second, want: 2, reads: 2},
			{key: "c", advance: time.Second, want: 3, reads: 3},
			{key: "b", want: 2, reads: 3},
			{key: "a", want: 4, reads: 4},
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Unix(0, 0)
			m := &Memo[int]{TTL: tc.ttl, Max: tc.max, Now: func() time.Time { return now }}
			reads := 0
			for i, s := range tc.steps {
				now = now.Add(s.advance)
				got, err := m.Do(s.key, func() (int, error) {
					reads++
					if s.fail {
						return 0, errors.New("no answer")
					}
					return reads, nil
				})
				if err != nil {
					got = -1
				}
				if got != s.want || reads != s.reads {
					t.Fatalf("step %d (%s): got %d after %d reads, want %d after %d", i, s.key, got, reads, s.want, s.reads)
				}
			}
		})
	}
}

// Callers that ask while a read is out share it: one read, one answer, kept or not.
func TestMemoJoinsAReadOut(t *testing.T) {
	for _, ttl := range []time.Duration{time.Minute, -1} {
		t.Run(ttl.String(), func(t *testing.T) {
			joined := make(chan struct{})
			m := &Memo[int]{TTL: ttl, joined: func(string) { joined <- struct{}{} }}
			var reads atomic.Int32
			started, release := make(chan struct{}), make(chan struct{})
			read := func() (int, error) {
				if reads.Add(1) == 1 {
					close(started)
				}
				<-release
				return 7, nil
			}
			const callers = 8
			got := make([]int, callers)
			var wg sync.WaitGroup
			wg.Go(func() { got[0], _ = m.Do("k", read) })
			<-started
			for i := 1; i < callers; i++ {
				wg.Go(func() { got[i], _ = m.Do("k", read) })
			}
			for range callers - 1 {
				<-joined // each joiner is about to wait on the read out
			}
			close(release)
			wg.Wait()
			if n := reads.Load(); n != 1 {
				t.Fatalf("%d reads, want 1", n)
			}
			if kept := m.Len(); kept != map[bool]int{true: 1, false: 0}[ttl > 0] {
				t.Fatalf("%d kept", kept)
			}
			for i, v := range got {
				if v != 7 {
					t.Fatalf("caller %d got %d", i, v)
				}
			}
		})
	}
}

func TestMemoForget(t *testing.T) {
	m := &Memo[int]{}
	reads := 0
	read := func() (int, error) { reads++; return reads, nil }
	for _, k := range []string{"ws1|a", "ws1|b", "ws2|a"} {
		_, _ = m.Do(k, read)
	}
	m.Forget(func(k string) bool { return k[:4] == "ws1|" })
	if m.Len() != 1 {
		t.Fatalf("kept %d, want 1", m.Len())
	}
	if v, _ := m.Do("ws2|a", read); v != 3 {
		t.Fatalf("ws2|a read again: %d", v)
	}
	if v, _ := m.Do("ws1|a", read); v != 4 {
		t.Fatalf("ws1|a not read again: %d", v)
	}
}
