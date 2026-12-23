package transcript

import (
	"bufio"
	"cmp"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/timex"
)

// A session that leads a team keeps its teammates' transcripts, and those of the agents it or they
// start, beside its own: <transcript without .jsonl>/subagents/agent-<agent id>.jsonl, each with an
// agent-<agent id>.meta.json naming it. A teammate in process (Workbench starts claude with
// teammateMode in-process) writes nothing to its lead's turn-end lines, so the lead's registry entry
// goes idle when its turn ends while the teammates still work. The teammate's own transcript is
// what tells: the teammate works while its last turn there has not ended. The lead's transcript
// does not: an idle_notification lags the teammate's end_turn, and a teammate woken by another
// teammate's message leaves no line in the lead's.

// TeamStale is how long after the last write to a team member's transcript a member whose turn has
// not ended still counts as working; a teammate waiting on an agent of its own (its Agent call has
// no result) writes nothing meanwhile, so for it the last write of any of the team's agents counts.
// Past it the member is taken for dead (its process stopped mid-turn: a crash, a TaskStop, a closed
// terminal) and the lead falls back to its turn. Over a team session of 98 teammates (122,000 gaps
// between writes inside their turns) the longest silence of a live one was 10 minutes, a foreground
// Bash call at its 10-minute cap; 20 minutes is twice that, and lets a dead one go 20 minutes after
// it stopped.
const TeamStale = 20 * time.Minute

// subagentMeta is the part of an agent-<id>.meta.json the team reads.
type subagentMeta struct {
	Name         string `json:"name"`
	Description  string `json:"description"`  // what an agent was started for, its name on the board where it has no name
	TaskKind     string `json:"taskKind"`     // "in_process_teammate" for a teammate
	RequestShape string `json:"requestShape"` // "background" or "foreground" for an agent
	Finished     bool   `json:"finished"`     // an agent's, once it returned
}

const teammateKind = "in_process_teammate"

type metaEntry struct {
	mtime time.Time
	meta  subagentMeta
}

// Team is what a session's team still runs: the teammates whose turn has not ended (by name), and
// the background agents not finished, each written to within TeamStale; asking is true when a
// teammate waits on the user's answer to a question of its own, which is the user's turn whatever
// else runs.
type Team struct {
	Teammates []string
	Agents    int
	Asking    bool
	Helpers   []board.Helper // the teammates and agents above, by name, with since when each runs
}

// team reads the team of the session whose transcript is path, at now.
func (c *Transcripts) team(path string, now time.Time) Team {
	dir := filepath.Join(strings.TrimSuffix(path, ".jsonl"), "subagents")
	ents, err := os.ReadDir(dir)
	if err != nil {
		return Team{}
	}
	type member struct {
		path  string
		mtime time.Time
		meta  subagentMeta
	}
	var members []member
	var agentsWrote time.Time // the last write of any agent (not a teammate) of the team
	for _, e := range ents {
		name := e.Name()
		if !strings.HasPrefix(name, "agent-") || !strings.HasSuffix(name, ".jsonl") {
			continue
		}
		fi, err := e.Info()
		if err != nil {
			continue
		}
		p := filepath.Join(dir, name)
		meta, ok := c.subagentMeta(strings.TrimSuffix(p, ".jsonl") + ".meta.json")
		if !ok {
			continue
		}
		if meta.TaskKind != teammateKind && fi.ModTime().After(agentsWrote) {
			agentsWrote = fi.ModTime()
		}
		members = append(members, member{p, fi.ModTime(), meta})
	}
	var t Team
	for _, m := range members {
		teammate := m.meta.TaskKind == teammateKind
		if !teammate && (m.meta.RequestShape != "background" || m.meta.Finished) {
			continue // a foreground agent: its caller's turn waits on it
		}
		if now.Sub(m.mtime) > TeamStale && now.Sub(agentsWrote) > TeamStale {
			continue
		}
		turn, tool := c.memberTurn(m.path)
		if now.Sub(m.mtime) > TeamStale && !waitsOnAgent(tool) {
			continue
		}
		switch turn {
		case TurnResponding, TurnTool:
			h := board.Helper{Name: cmpName(cmp.Or(m.meta.Name, m.meta.Description), m.path), Kind: board.HelperAgent, Started: c.startedAt(m.path), Wrote: m.mtime}
			if teammate {
				h.Name, h.Kind = cmpName(m.meta.Name, m.path), board.HelperTeammate
				t.Teammates = append(t.Teammates, h.Name)
			} else {
				t.Agents++
			}
			t.Helpers = append(t.Helpers, h)
		case TurnAsking:
			t.Asking = t.Asking || teammate
		}
	}
	slices.Sort(t.Teammates)
	slices.SortFunc(t.Helpers, func(a, b board.Helper) int {
		return cmp.Or(strings.Compare(a.Kind, b.Kind), strings.Compare(a.Name, b.Name))
	})
	return t
}

// startedAt is when a team member began: the time of its transcript's first line that has one, read
// once per file (a member's start never changes); zero when none says.
func (c *Transcripts) startedAt(path string) time.Time {
	if t, ok := c.started[path]; ok {
		return t
	}
	var at time.Time
	if f, err := os.Open(path); err == nil {
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for i := 0; i < 20 && sc.Scan() && at.IsZero(); i++ {
			var line struct {
				Timestamp time.Time `json:"timestamp"`
			}
			if json.Unmarshal(sc.Bytes(), &line) == nil {
				at = line.Timestamp
			}
		}
		f.Close()
	}
	if c.started == nil {
		c.started = map[string]time.Time{}
	}
	c.started[path] = at
	return at
}

// Running lists what a turn that ended left running (ti, Info's): its teammates and background agents
// by name where the team names them, the rest of the agents and the workflows by kind alone; none for
// a turn that did not end. It counts what the dashboard's background detail counts, from the same
// fields; a background shell is none of it.
func Running(ti *board.TranscriptInfo) []board.Helper {
	if ti == nil || ti.Turn != TurnEnded {
		return nil
	}
	var out []board.Helper
	named := map[string]board.Helper{}
	agents := 0
	for _, h := range ti.Helpers {
		named[h.Kind+"\x00"+h.Name] = h
		if h.Kind == board.HelperAgent && agents < ti.PendingAgents {
			out = append(out, h)
			agents++
		}
	}
	teammates := make([]board.Helper, 0, ti.PendingTeammates)
	for i := 0; i < ti.PendingTeammates; i++ {
		h := board.Helper{Kind: board.HelperTeammate}
		if i < len(ti.Teammates) {
			h = cmp.Or(named[board.HelperTeammate+"\x00"+ti.Teammates[i]], board.Helper{Name: ti.Teammates[i], Kind: board.HelperTeammate})
		}
		teammates = append(teammates, h)
	}
	out = append(teammates, out...)
	for ; agents < ti.PendingAgents; agents++ {
		out = append(out, board.Helper{Kind: board.HelperAgent})
	}
	for range ti.PendingWorkflows {
		out = append(out, board.Helper{Kind: board.HelperWorkflow})
	}
	return out
}

// Since is the summary of a conversation as the claude process started at since runs it. One rule
// drops what an earlier process left (a crash, a restart): a helper whose transcript was last
// written before since is gone with that process, and one that wrote since is not, whichever process
// ended the turn (a teammate in a tmux pane of its own outlives its lead). A turn that ended before
// since was the earlier process's, so what only its counts tell (workflows, agents with no member
// file) and helpers with no write known are dropped with it. A zero since changes nothing.
func Since(ti *board.TranscriptInfo, since time.Time) *board.TranscriptInfo {
	if ti == nil || since.IsZero() || ti.Turn != TurnEnded || ti.PendingAgents+ti.PendingWorkflows+ti.PendingTeammates == 0 {
		return ti
	}
	at := timex.ParseRFC3339(ti.TurnAt)
	earlier := !at.IsZero() && at.Before(since)
	cp := *ti
	cp.Helpers, cp.Teammates = nil, nil
	gone, agents := 0, 0
	for _, h := range ti.Helpers {
		if h.Wrote.IsZero() && earlier || !h.Wrote.IsZero() && h.Wrote.Before(since) {
			if h.Kind == board.HelperAgent {
				gone++
			}
			continue
		}
		cp.Helpers = append(cp.Helpers, h)
		switch h.Kind {
		case board.HelperTeammate:
			cp.Teammates = append(cp.Teammates, h.Name)
		case board.HelperAgent:
			agents++
		}
	}
	cp.PendingTeammates, cp.PendingAgents = len(cp.Teammates), max(0, ti.PendingAgents-gone)
	if earlier {
		cp.PendingWorkflows, cp.PendingAgents = 0, agents
	}
	return &cp
}

// cmpName is a teammate's name, else its agent id from the file name.
func cmpName(name, path string) string {
	if name != "" {
		return name
	}
	return strings.TrimSuffix(strings.TrimPrefix(filepath.Base(path), "agent-"), ".jsonl")
}

// subagentMeta reads a member's meta file, again only once it changed (an agent's gains finished
// when it returns). A member without one yet (it is being started) is skipped.
func (c *Transcripts) subagentMeta(path string) (subagentMeta, bool) {
	fi, err := os.Stat(path)
	if err != nil {
		return subagentMeta{}, false
	}
	if c.metas == nil {
		c.metas, c.usedMeta = map[string]metaEntry{}, map[string]bool{}
	}
	c.usedMeta[path] = true
	if e, ok := c.metas[path]; ok && e.mtime.Equal(fi.ModTime()) {
		return e.meta, true
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return subagentMeta{}, false
	}
	var m subagentMeta
	if json.Unmarshal(data, &m) != nil {
		return subagentMeta{}, false
	}
	c.metas[path] = metaEntry{fi.ModTime(), m}
	return m, true
}

// memberTurn is where a member's last turn stands, its transcript followed as a session's is. A
// member's lines are all sidechain lines.
func (c *Transcripts) memberTurn(path string) (turn, tool string) {
	ti := c.read(path, true)
	if ti == nil {
		return "", ""
	}
	return ti.Turn, ti.PendingTool
}

// waitsOnAgent says whether a member's pending tools (PendingTool's list) include an agent it started.
func waitsOnAgent(tools string) bool {
	for t := range strings.SplitSeq(tools, ", ") {
		if t == "Agent" || t == "Task" {
			return true
		}
	}
	return false
}
