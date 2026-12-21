package asks

import (
	"reflect"
	"testing"

	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

func TestAllSortsOldestFirst(t *testing.T) {
	saved := Sources
	t.Cleanup(func() { Sources = saved })
	fixed := func(asks ...Ask) Source { return func(*serverpkg.Server) []Ask { return asks } }
	Sources = []Source{
		fixed(Ask{ID: "late", Since: "2026-12-01T11:00:00Z"}, Ask{ID: "untimed"}),
		fixed(Ask{ID: "early", Since: "2026-12-01T08:00:00Z"}),
	}
	var got []string
	for _, a := range All(nil) {
		got = append(got, a.ID)
	}
	if want := []string{"early", "late", "untimed"}; !reflect.DeepEqual(got, want) {
		t.Errorf("order %v, want %v", got, want)
	}
	Sources = nil
	if got := All(nil); got == nil || len(got) != 0 {
		t.Errorf("no sources gave %#v, want an empty list", got)
	}
}
