package config

import "testing"

func TestStartLines(t *testing.T) {
	for got, want := range map[string]string{
		ReposLine([]string{"api", "web"}): "Repos: api, web",
		QAEnvLine("sandbox"):              "QA env: sandbox",
		StopAfterLine("research"):         "Stop after: research",
		MaxPassesLine(9):                  "Max passes: 9",
	} {
		if got != want {
			t.Errorf("%q, want %q", got, want)
		}
	}
}
