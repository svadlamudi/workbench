//go:build darwin || linux

package askspace

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestAddPastesOfReadsAsThePageDoes(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("testdata", "reviewpastes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fx struct {
		Cases []struct {
			Text   string     `json:"text"`
			Groups []addGroup `json:"groups"`
			NTKeys []string   `json:"ntKeys"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(data, &fx); err != nil {
		t.Fatal(err)
	}
	if len(fx.Cases) < 10 {
		t.Fatalf("the fixture holds %d cases", len(fx.Cases))
	}
	for _, c := range fx.Cases {
		got := addPastesOf(c.Text)
		if !reflect.DeepEqual(got, c.Groups) {
			t.Errorf("addPastesOf(%q) = %+v, the page reads %+v", c.Text, got, c.Groups)
		}
		keys := []string{}
		for _, g := range got {
			keys = append(keys, addNTKey(g))
		}
		if !reflect.DeepEqual(keys, c.NTKeys) {
			t.Errorf("addNTKey of %q = %q, the page words %q", c.Text, keys, c.NTKeys)
		}
	}
}

func TestAddPRName(t *testing.T) {
	for in, want := range map[string]string{
		"https://github.com/acme/web/pull/88":  "web#88",
		"https://github.com/acme/api/pull/007": "api#7",
		"not a link":                           "not a link",
	} {
		if got := addPRName(in); got != want {
			t.Errorf("addPRName(%q) = %q, want %q", in, got, want)
		}
	}
}
