package jira

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDocRoleResearch(t *testing.T) {
	for name, want := range map[string]string{
		"PROJ-12-research.md":         DocResearch,
		"PROJ-12-research-consent.md": DocResearch,
		"PROJ-12-consent-plan.md":     DocPlan,
		"PROJ-12-qa-2.md":             DocQA,
	} {
		if role, _ := DocRole(name, "PROJ-12", nil); role != want {
			t.Errorf("DocRole(%s) = %q, want %q", name, role, want)
		}
	}
}

func writeDocs(t *testing.T, names ...string) string {
	t.Helper()
	dir := t.TempDir()
	for _, n := range names {
		if err := os.WriteFile(filepath.Join(dir, n), []byte("# "+n+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestResearchListedApartFromPlans(t *testing.T) {
	dir := writeDocs(t, "PROJ-12-research.md", "PROJ-12-consent-plan.md", "PROJ-12-review.md")
	docs := readTicketDocs([]string{dir}, "PROJ-12", nil)
	if len(docs.Research) != 1 || docs.Research[0].Name != "PROJ-12-research.md" {
		t.Errorf("research = %+v, want PROJ-12-research.md alone", docs.Research)
	}
	if len(docs.Plans) != 1 || docs.Plans[0].Name != "PROJ-12-consent-plan.md" {
		t.Errorf("plans = %+v, want PROJ-12-consent-plan.md alone", docs.Plans)
	}
	research := map[string]bool{}
	for _, p := range listPlanFiles([]string{dir}, "PROJ-12", nil) {
		research[p.Name] = p.Research
	}
	if want := map[string]bool{"PROJ-12-research.md": true, "PROJ-12-consent-plan.md": false}; len(research) != 2 || research["PROJ-12-research.md"] != want["PROJ-12-research.md"] || research["PROJ-12-consent-plan.md"] {
		t.Errorf("the Plan tab's files = %v, want %v", research, want)
	}
}
