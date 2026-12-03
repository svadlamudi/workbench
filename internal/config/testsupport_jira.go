//go:build darwin || linux

package config

import (
	"github.com/svadlamudi/workbench/internal/testkit"
)

// SetExampleJira gives c the example profile's Jira settings: its workflow (ExampleFlow), its fields
// and its examples.
func SetExampleJira(c *Config) {
	c.JiraWorkflow = ExampleFlow.Config()
	c.JiraFields = &JiraFieldsConfig{Team: testkit.ExampleTeamField, EpicLink: testkit.ExampleEpicLinkField}
	c.Examples = &ExamplesConfig{IssueKey: "PROJ-123", Repo: "acme/api", File: "api/server.go", ReviewFile: "worker/server.go", CustomField: "customfield_12345"}
}
