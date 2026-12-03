package main

import (
	"cmp"
	"log/slog"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Claude Code rewrites its registry entry (registry.go) only when its status changes, with no
// heartbeat, and a process can stop rewriting it: its entry then says busy, or waiting, for good
// while the claude goes on working and idling. Its transcript and its terminal tell better. An entry
// is stale (staleStatus) once its busy or waiting status went unwritten for registryStale while the
// transcript shows a later turn ended for good, nothing left running: Claude rewrites the status as a
// turn ends. A stale entry of a claude in a pane of the terminals gives way to what the pane's last
// lines show (classifyScreen), idle, busy or waiting; when they show nothing the registry's status
// stands. Whatever the registry says, a claude whose screen asks the user something takes no prompt.

const (
	// registryStale is how long a busy or waiting status goes unwritten before a later turn's end can
	// make it stale.
	registryStale = 2 * time.Minute
	// screenKept is how long the dashboard uses a pane's screen read again, so that a poll reads few.
	screenKept = 5 * time.Second
	// screenLines is how many lines above the visible screen a read takes, and of the screen's last
	// lines how many tell.
	screenLines = 25
	// promptReach is how near the bottom, in lines that are not blank, claude's input prompt shows:
	// below it are only the input box's bottom edge, the status line and the footer.
	promptReach = 12
)

// What Claude Code's screen shows, as classifyScreen reads it. The hints are matched in any case.
const (
	screenInterrupt = "to interrupt"   // the footer's hint while a turn runs, "esc to interrupt" unless the key is rebound
	screenCancel    = "esc to cancel"  // the footer of a permission prompt, a question or a dialog
	screenAsk       = "Do you want to" // how a permission prompt asks, its options under it
	screenPointer   = "❯"              // the input prompt, and the pointer at a menu's option
	screenBoxed     = "│ >"            // the input prompt in the bordered box of older versions
	screenTops      = "─╭"             // what the input box's top edge starts with: a rule, or a box's corner
	screenBottoms   = "─╰"             // and its bottom edge
	screenSpinner   = "·✢✳✶✻✽"         // the frames of the spinner starting the line of a running turn
	screenEllipsis  = "…"              // ends the spinner's verb while its turn runs
)

// screenUnknown is a screen that tells nothing: the registry's status stands.
const screenUnknown = ""

// screenOption is a numbered menu's option under the pointer, "❯ 1. Yes", its line's indent trimmed.
var screenOption = regexp.MustCompile(`^❯\s*\d+\.`)

// screenCapture is the tmux command reading a pane's screen: its visible lines and screenLines above
// them, wrapped lines joined.
func screenCapture(paneID string) []string {
	return []string{"capture-pane", "-p", "-J", "-t", paneID, "-S", "-" + strconv.Itoa(screenLines)}
}

// classifyScreen reads a claude's state off its pane's screen. With the input prompt in its box near
// the bottom (promptLine) each sign counts only where Claude Code draws it, as the conversation above
// the box can quote any: claudeWaiting for a dialog below the prompt (asksUser), where typed keys
// would pick an answer; claudeBusy for the line of a running turn's spinner above the box (spinning),
// or for the footer's hint to interrupt it below the box, which a narrow pane cuts; else claudeIdle.
// Without the input prompt, claudeWaiting for a dialog anywhere, claudeBusy for a spinner's line,
// else screenUnknown. A numbered line under the pointer above the input prompt is a prompt of the
// user's in the history, not a menu.
func classifyScreen(screen string) string {
	lines := lastLines(screen, screenLines)
	at, bottom := promptLine(lines)
	above, below, footer := lines, lines, []string(nil)
	if at >= 0 {
		above, below, footer = lines[:at], lines[at+1:], lines[bottom+1:]
	}
	switch {
	case asksUser(below):
		return claudeWaiting
	case slices.ContainsFunc(above, spinning) || slices.ContainsFunc(footer, offersInterrupt):
		return claudeBusy
	case at >= 0:
		return claudeIdle
	}
	return screenUnknown
}

// lastLines is the last n lines of a screen, without the blank lines after its last text or the
// spaces a line ends with.
func lastLines(screen string, n int) []string {
	lines := strings.Split(screen, "\n")
	for i, l := range lines {
		lines[i] = strings.TrimRight(l, " \t\r")
	}
	for len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return lines[max(0, len(lines)-n):]
}

// offersCancel reports a line showing a dialog's key hint to cancel it.
func offersCancel(line string) bool { return strings.Contains(strings.ToLower(line), screenCancel) }

// offersInterrupt reports a line showing a running turn's key hint to interrupt it.
func offersInterrupt(line string) bool {
	return strings.Contains(strings.ToLower(line), screenInterrupt)
}

// asksUser reports a dialog in lines: its footer's "Esc to cancel", a numbered menu's option under the
// pointer, or a permission prompt asking (asksPermission).
func asksUser(lines []string) bool {
	return slices.ContainsFunc(lines, offersCancel) || slices.ContainsFunc(lines, isMenuOption) || asksPermission(lines)
}

func isMenuOption(line string) bool { return screenOption.MatchString(strings.TrimLeft(line, " ")) }

// asksPermission reports a permission prompt whose options carry no numbers: its question, "Do you
// want to …?", right above the pointer at an option.
func asksPermission(lines []string) bool {
	for i, l := range lines[:max(0, len(lines)-1)] {
		if strings.Contains(l, screenAsk) && strings.HasSuffix(l, "?") && strings.HasPrefix(strings.TrimLeft(lines[i+1], " "), screenPointer) {
			return true
		}
	}
	return false
}

// spinning reports the line of a running turn's spinner, which a frame of the spinner starts at the
// screen's left edge: its verb ends in an ellipsis, its time and tokens in parentheses after it,
// "✻ Brewing… (3m 12s · ↓ 8.1k tokens)", or it says how to interrupt the turn (a retry's wait). The
// line a turn leaves, "✻ Brewed for 43s", does neither, and the conversation's text is indented under
// its message's bullet.
func spinning(line string) bool {
	frame, size := utf8.DecodeRuneInString(line)
	rest, framed := strings.CutPrefix(line[size:], " ")
	verb, _, _ := strings.Cut(rest, " (")
	return framed && strings.ContainsRune(screenSpinner, frame) && (strings.HasSuffix(verb, screenEllipsis) || offersInterrupt(rest))
}

// promptLine is the index of claude's input prompt in lines and that of its input box's bottom edge,
// both -1 when none shows: within promptReach lines of the bottom, a line starting with the prompt
// that is no menu's option, right under the input box's top edge and with its bottom edge below.
func promptLine(lines []string) (at, bottom int) {
	seen, bottom := 0, -1
	for i := len(lines) - 1; i > 0 && seen < promptReach; i-- {
		line := strings.TrimLeft(lines[i], " ")
		if line == "" {
			continue
		}
		seen++
		prompt := strings.HasPrefix(line, screenPointer) && !isMenuOption(line) || strings.HasPrefix(line, screenBoxed)
		if prompt && bottom >= 0 && startsWithAny(lines[i-1], screenTops) {
			return i, bottom
		}
		if startsWithAny(line, screenBottoms) {
			bottom = i
		}
	}
	return -1, -1
}

// startsWithAny reports a line whose first character, past its indent, is one of chars.
func startsWithAny(line, chars string) bool {
	r, _ := utf8.DecodeRuneInString(strings.TrimLeft(line, " "))
	return strings.ContainsRune(chars, r)
}

// staleStatus reports a registry entry saying busy or waiting that Claude last rewrote over
// registryStale ago, of a claude whose transcript (read only then) shows a later turn ended for good
// with no workflow or agent left running: Claude rewrites the status as a turn ends, so the entry
// outlived what it said. A turn's end that leaves work running, or its Stop hooks, keeps a claude
// busy. An entry without a time, or of a claude without a transcript, is never stale.
func staleStatus(p *claudeProc, now time.Time, transcript func() *transcriptInfo) bool {
	at := msTime(cmp.Or(p.StatusUpdatedAt, p.UpdatedAt))
	if (p.Status != claudeBusy && p.Status != claudeWaiting) || at.IsZero() || now.Sub(at) <= registryStale {
		return false
	}
	ti := transcript()
	return ti != nil && ti.closed && ti.PendingWorkflows == 0 && ti.PendingAgents == 0 && parseRFC3339(ti.TurnAt).After(at)
}

// ownPane reports whether a live claude runs in a pane by the strongest evidence: the tmux field of
// its entry names the pane, or the pane's process is the claude or its parent (a shell it was started
// from). A pane tagged with its conversation alone may show another claude's screen.
func ownPane(p *claudeProc, pane *tmuxPane, parent func(int) int) bool {
	if session, id, ok := tmuxPaneOf(p.Tmux); ok && session == pane.Session && id == pane.PaneID {
		return true
	}
	return pane.PanePID > 1 && (pane.PanePID == p.PID || pane.PanePID == parent(p.PID))
}

// claudeScreens keeps, for a server, what the screens of its terminals' panes showed lately, and the
// stale registry entries it logged.
type claudeScreens struct {
	mu     sync.Mutex
	reads  map[string]screenRead // by tmux socket and pane id
	logged map[int]int64         // by pid: the status time of the stale entry logged
}

// screenRead is what a pane's screen showed, and when.
type screenRead struct {
	state string
	at    time.Time
}

// screensBySrv holds each server's claudeScreens, which its dashboard and its ticket routes share.
var screensBySrv sync.Map // *server -> *claudeScreens

func screensOf(s *server) *claudeScreens {
	cs, _ := screensBySrv.LoadOrStore(s, &claudeScreens{reads: map[string]screenRead{}, logged: map[int]int64{}})
	return cs.(*claudeScreens)
}

// shownStatus is the status of a live claude whose registry entry p is stale (staleStatus), in its own
// pane of the terminals, by what the pane's screen shows: the registry's when the screen tells
// nothing. The first time the screen finds such a claude idle, the stale entry is logged.
func (cs *claudeScreens) shownStatus(p *claudeProc, pane *tmuxPane, shown string, now time.Time) string {
	switch shown {
	case screenUnknown:
		return p.Status
	case claudeIdle:
		cs.noteStale(p, pane, now)
	}
	return shown
}

// screenReader reads the screen of a pane (screenCapture) through the tmux of its caller; a read
// within maxAge is used again.
type screenReader struct {
	capture func(pane *tmuxPane) (string, error)
	maxAge  time.Duration
}

// read is what a pane's screen shows, screenUnknown when it cannot be read.
func (cs *claudeScreens) read(pane *tmuxPane, now time.Time, reader screenReader) string {
	key := pane.Socket + "\x00" + pane.PaneID
	cs.mu.Lock()
	last, ok := cs.reads[key]
	cs.mu.Unlock()
	if age := now.Sub(last.at); ok && age >= 0 && age < reader.maxAge {
		return last.state
	}
	state := screenUnknown
	if screen, err := reader.capture(pane); err == nil {
		state = classifyScreen(screen)
	}
	cs.mu.Lock()
	defer cs.mu.Unlock()
	for k, r := range cs.reads {
		if now.Sub(r.at) >= screenKept {
			delete(cs.reads, k)
		}
	}
	cs.reads[key] = screenRead{state: state, at: now}
	return state
}

// noteStale logs a claude whose screen shows it idle while its registry entry says otherwise, once
// for each entry Claude left stale.
func (cs *claudeScreens) noteStale(p *claudeProc, pane *tmuxPane, now time.Time) {
	at := cmp.Or(p.StatusUpdatedAt, p.UpdatedAt)
	cs.mu.Lock()
	seen := cs.logged[p.PID] == at
	cs.logged[p.PID] = at
	cs.mu.Unlock()
	if !seen {
		slog.Info("claude registry looks stale", "pid", p.PID, "pane", pane.Session+":"+pane.PaneID, "status", p.Status,
			"age", now.Sub(msTime(at)).Round(time.Second))
	}
}

// tmuxPane is a pane of the terminals' tmux server, with the session tags Workbench sets.
type tmuxPane struct {
	Socket        string `json:"socket"`
	Session       string `json:"session"`
	PaneID        string `json:"paneId"`
	Workspace     string `json:"workspace,omitempty"`     // @cb_workspace
	Ticket        string `json:"ticket,omitempty"`        // @cb_ticket
	Kind          string `json:"kind,omitempty"`          // @cb_kind: shell, claude or codex
	Role          string `json:"role,omitempty"`          // @cb_role: ticket or adhoc
	ClaudeSession string `json:"claudeSession,omitempty"` // @cb_claude_session, the launch's transcript id
	PanePID       int    `json:"panePid"`
	Command       string `json:"command"`
	CWD           string `json:"cwd,omitempty"`
	Title         string `json:"title"`
	Dead          bool   `json:"dead"`
	DeadStatus    *int   `json:"deadStatus,omitempty"`
	DeadSignal    *int   `json:"deadSignal,omitempty"`
	DeadTime      int64  `json:"deadTime,omitempty"`
	Bell          bool   `json:"bell"`
	Activity      int64  `json:"activity"` // the window's last output, unix seconds
	Attached      int    `json:"attached"`
	Created       int64  `json:"created,omitempty"`

	active bool // the active pane of its session's active window
}
