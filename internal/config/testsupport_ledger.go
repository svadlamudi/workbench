package config

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// WithExampleProfile gives cfg the settings of the example profile (examples/profile/profile.json),
// as the profile would set them: its dev env dev, its Jira workflow, its operations and the rest.
func WithExampleProfile(t *testing.T, cfg *Config) *Config {
	t.Helper()
	if err := json.Unmarshal([]byte(testkit.ReadText(t, filepath.Join(testkit.ExampleProfile, "profile.json"))), cfg); err != nil {
		t.Fatal(err)
	}
	return cfg
}

// ExampleJiraWorkflow is the example profile's jira_workflow block.
func ExampleJiraWorkflow(t *testing.T) *JiraWorkflowConfig {
	t.Helper()
	return WithExampleProfile(t, &Config{}).JiraWorkflow
}

// ExampleWorkflow is the example profile's Jira workflow, Jira on.
func ExampleWorkflow(t *testing.T) Workflow {
	t.Helper()
	return (&Config{TwgCLI: "twg", JiraWorkflow: ExampleJiraWorkflow(t)}).EffectiveJiraWorkflow()
}
