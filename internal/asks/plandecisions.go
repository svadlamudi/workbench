package asks

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/jira"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
)

// KindDecision is the kind of an ask a plan's decision makes.
const KindDecision = "decision"

func init() { Sources = append(Sources, planDecisions) }

// Decision is a decision of a plan's `## Decisions` block: `### D<N> <question>`, each option a list
// item `- (recommended) <label> — <detail>`; an option marked (chosen) or [x], or an `Answer:` line,
// answers it.
type Decision struct {
	N       int
	Text    string
	Options []Option
	Answer  string
}

var (
	decisionHead = regexp.MustCompile(`^###\s+D(\d+)\b[\s.:·—-]*(.*)$`)
	decisionOpt  = regexp.MustCompile(`(?i)^\s*[-*+]\s+(?:\[([ xX])\]\s*)?((?:\((?:recommended|chosen|your pick|picked)\)\s*)*)(.*)$`)
	decisionAns  = regexp.MustCompile(`(?i)^\s*(?:\*\*)?(?:answer|answered|decided|chosen)(?:\s*\([^)\n]*\))?(?:\*\*)?\s*:(?:\*\*)?\s*(.+)$`)
	optionCut    = regexp.MustCompile(`\s+[—–]\s+|\s+-\s+|:\s+`)
	fenceLine    = regexp.MustCompile("^ {0,3}(```|~~~)")
)

// ParseDecisions reads the decisions of a plan's `## Decisions` block, as planutil.decisionsOf does.
func ParseDecisions(markdown string) []Decision {
	var out []Decision
	in, fenced := false, false
	for _, line := range strings.Split(markdown, "\n") {
		if fenceLine.MatchString(line) {
			fenced = !fenced
			continue
		}
		if fenced {
			continue
		}
		if strings.HasPrefix(line, "## ") {
			in = strings.HasPrefix(strings.ToLower(strings.TrimSpace(line[3:])), "decisions")
			continue
		}
		if !in {
			continue
		}
		if m := decisionHead.FindStringSubmatch(line); m != nil {
			var n int
			fmt.Sscan(m[1], &n)
			out = append(out, Decision{N: n, Text: strings.TrimSpace(m[2])})
			continue
		}
		if len(out) == 0 {
			continue
		}
		d := &out[len(out)-1]
		if m := decisionAns.FindStringSubmatch(line); m != nil {
			d.Answer = strings.TrimSpace(m[1])
			continue
		}
		m := decisionOpt.FindStringSubmatch(line)
		if m == nil || strings.TrimSpace(m[3]) == "" {
			continue
		}
		tags, body := strings.ToLower(m[2]), strings.TrimSpace(m[3])
		o := Option{Label: body, Recommended: strings.Contains(tags, "recommended")}
		if loc := optionCut.FindStringIndex(body); loc != nil {
			o.Label, o.Detail = body[:loc[0]], strings.TrimSpace(body[loc[1]:])
		}
		o.Label = strings.TrimSpace(strings.ReplaceAll(o.Label, "**", ""))
		d.Options = append(d.Options, o)
		chosen := strings.Contains(tags, "chosen") || strings.Contains(tags, "pick") || strings.EqualFold(m[1], "x")
		if chosen && d.Answer == "" {
			d.Answer = o.Label
		}
	}
	return out
}

// DecisionAskID names decision n of key's plan, as the Plan tab names it (planutil.askId).
func DecisionAskID(key string, n int) string { return fmt.Sprintf("plan:%s:D%d", key, n) }

// planDecisions is the open decisions of the newest plan of each ticket with a space.
func planDecisions(s *serverpkg.Server) []Ask {
	return PlanDecisionAsks(s.Cfg)
}

// PlanDecisionAsks lists an ask per open decision of the newest plan of each ticket whose space is in
// the spaces folder, the ask's workspace that space.
func PlanDecisionAsks(cfg *configpkg.Config) []Ask {
	spaces := cfg.EffectiveSpacesDir()
	ents, _ := os.ReadDir(spaces)
	var out []Ask
	for _, e := range ents {
		if !e.IsDir() || !keyspkg.TicketKeyRe.MatchString(e.Name()) {
			continue
		}
		out = append(out, ticketDecisions(cfg, e.Name(), filepath.Join(spaces, e.Name()))...)
	}
	return out
}

func ticketDecisions(cfg *configpkg.Config, key, workspace string) []Ask {
	path, mtime := newestPlan(cfg, key)
	if path == "" {
		return nil
	}
	md, err := readCapped(path, jira.MaxPlanDoc)
	if err != nil {
		return nil
	}
	var out []Ask
	for _, d := range ParseDecisions(md) {
		if d.Answer != "" {
			continue
		}
		out = append(out, Ask{
			ID: DecisionAskID(key, d.N), Workspace: workspace, Key: key, Kind: KindDecision,
			Title: d.Text, AskedBy: "planner agent", Since: mtime.UTC().Format(time.RFC3339),
			Ref: fmt.Sprintf("%s#D%d", path, d.N), Context: fmt.Sprintf("D%d · %s", d.N, filepath.Base(path)),
			Options: d.Options, State: "open", Delivery: "message",
		})
	}
	return out
}

// newestPlan is the path of key's newest plan in its docs folders (DocRole), "" for none.
func newestPlan(cfg *configpkg.Config, key string) (string, time.Time) {
	longer := keyspkg.LongerKeys(key, cfg.EffectiveDocsDir(), cfg.EffectiveTicketsDir(), cfg.EffectiveSpacesDir())
	var best string
	var at time.Time
	for _, e := range spacespkg.DocEntries(spacespkg.TicketDocDirs(cfg, key)) {
		if role, _ := jira.DocRole(e.Name(), key, longer); role != jira.DocPlan {
			continue
		}
		fi, err := e.Info()
		if err == nil && (best == "" || fi.ModTime().After(at)) {
			best, at = e.Path(), fi.ModTime()
		}
	}
	return best, at
}

func readCapped(path string, max int64) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, max))
	return string(data), err
}
