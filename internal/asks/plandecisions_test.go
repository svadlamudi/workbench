package asks

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
)

func fixturePlan(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "PROJ-12-consent-plan.md"))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestParseDecisions(t *testing.T) {
	ds := ParseDecisions(fixturePlan(t))
	type row struct {
		N       int
		Text    string
		Options int
		Answer  string
	}
	var got []row
	for _, d := range ds {
		got = append(got, row{d.N, d.Text, len(d.Options), d.Answer})
	}
	want := []row{{1, "Approval age", 2, "Accept any age"}, {2, "Ship behind a flag?", 3, ""}, {3, "Account ID", 2, "Store it"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("decisions %+v, want %+v", got, want)
	}
	if o := ds[1].Options[0]; o.Label != "Global flag, off by default" || !o.Recommended || o.Detail != "`admin_approval`: ship dark" {
		t.Errorf("D2's first option %+v", o)
	}
}

func TestParseDecisionsAnswerVariants(t *testing.T) {
	tests := []struct {
		name, line, want string
	}{
		{"bare", "Answer: keep it", "keep it"},
		{"who answered", "Answer (the owner, in their words): \"close out the run\"", "\"close out the run\""},
		{"bold", "**Answer:** append instead", "append instead"},
		{"bold with who", "**Answer (the owner):** stateless", "stateless"},
		{"prose is not an answer", "Answered in round 16 by the owner", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ds := ParseDecisions("## Decisions\n### D37 Timed out\n- (recommended) Check\n\n" + tt.line + "\n")
			if len(ds) != 1 || ds[0].Answer != tt.want {
				t.Fatalf("answer of %q = %+v, want %q", tt.line, ds, tt.want)
			}
		})
	}
}

func TestPlanDecisionAsksListsOpenOnes(t *testing.T) {
	root := t.TempDir()
	cfg := &configpkg.Config{Builtin: &configpkg.SettingDefaults{}, SpacesDir: filepath.Join(root, "spaces"), DocsDir: filepath.Join(root, "docs")}
	docs := filepath.Join(cfg.EffectiveSpacesDir(), "PROJ-12", cfg.EffectiveSpaceDocsFolder())
	if err := os.MkdirAll(docs, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(docs, "PROJ-12-consent-plan.md"), []byte(fixturePlan(t)), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(docs, "PROJ-12-research.md"), []byte("## Decisions\n### D9 Not a plan\n- one\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	asks := PlanDecisionAsks(cfg)
	if len(asks) != 1 {
		t.Fatalf("asks %+v, want D2 alone", asks)
	}
	a := asks[0]
	if a.ID != "plan:PROJ-12:D2" || a.Kind != KindDecision || a.Key != "PROJ-12" || a.State != "open" || len(a.Options) != 3 ||
		a.Workspace != filepath.Join(cfg.EffectiveSpacesDir(), "PROJ-12") || filepath.Base(a.Ref) != "PROJ-12-consent-plan.md#D2" {
		t.Errorf("ask %+v", a)
	}
}
