//go:build darwin || linux

package agent

import (
	"net/http"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/today"
	"github.com/svadlamudi/workbench/internal/walkthrough"
)

// The agent reads day_start anew on each use: once Today settings change it, the briefing's day
// when none is asked for, the days a briefing may be started for and today's spend follow at once.
func TestTodaySettingsMoveTheAgentsDay(t *testing.T) {
	e := newAgentsEnv(t)
	friday := time.Date(2026, 10, 16, 7, 30, 0, 0, time.UTC) // Thursday's until 08:00
	e.a.now, e.a.loc = func() time.Time { return friday }, time.UTC
	d := today.NewTodayDigester(e.a.s)
	d.Now, d.Loc = e.a.now, e.a.loc
	e.mux.HandleFunc("POST /api/today/settings", d.HandleSettings)
	c := e.create()
	e.a.mu.Lock()
	conv := e.a.conversations()[c.ID]
	conv.Messages = append(conv.Messages, agentrun.AgentMessage{ID: "0000000a", Role: walkthrough.AgentAnswer, At: friday.Add(-time.Hour), CostUSD: 0.5},
		agentrun.AgentMessage{ID: "0000000b", Role: walkthrough.AgentAnswer, At: friday.Add(-15 * time.Minute), CostUSD: 0.25})
	e.a.mu.Unlock()
	if v := e.briefing(""); v.Day != "2026-10-15" || v.Spend != (agentSpend{TodayUSD: 0.75, WeekUSD: 0.75, TurnsToday: 2, TurnsWeek: 2}) {
		t.Fatalf("before: %+v", v)
	}

	if rec := testkit.Call(t, e.mux, "POST", "/api/today/settings", map[string]string{"day_start": "07:00"}); rec.Code != http.StatusOK {
		t.Fatalf("day_start 07:00: code %d, %q", rec.Code, rec.Body)
	}
	if v := e.briefing(""); v.Day != "2026-10-16" || v.Spend != (agentSpend{TodayUSD: 0.25, WeekUSD: 0.75, TurnsToday: 1, TurnsWeek: 2}) {
		t.Errorf("after day_start 07:00: %+v", v)
	}
	if rec := e.post("briefing", map[string]any{"day": "2026-10-14"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a briefing two days before the new today: code %d, %q", rec.Code, rec.Body)
	}
}
