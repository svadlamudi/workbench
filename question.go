//go:build darwin || linux

package main

import (
	"cmp"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
)

// A question's conversations, Ask a Question's (askspace.js): a conversation of the Agent tab of kind
// question, asked in a workspace (the main space at origin/main, a ticket's workspace as it is, or a
// PR space), whose turns read and explain only. Its claude has reading and searching and the web
// (agentQuestionTools) under --restricted and --permission-mode dontAsk, and a shell only for the
// reads of Jira and GitHub through the gate, while either is on (agentQuestionKit): never git, whose
// --output writes a file, nor the ticket CLI; with the plugins of agent_plugins (agentplugins.go).
// Codex has its read-only sandbox with its live web search (codexLive), and both the question's rules (agentQuestionPrompt), in a
// task space too. Its turn's snapshot is the workspace's. It changes nothing itself: it proposes, as
// cards the user applies, opening a file, a message to a ticket's Claude session and the writes to Jira
// and GitHub (agentQuestionActions), a GitHub card's repo one of the workspace's.
// A walkthrough of an answer (walkthrough.go's walkModeCode) tours the code the answer is about; the
// conversations' list says which questions have an answer to tour (agentSummary.Toured).

// agentQuestionPrompt is the system prompt of a question's conversations, with the workspace, its
// ticket, the agent's tools, how it goes about Jira and GitHub, the writes it may propose there and
// the examples' file filled in.
const agentQuestionPrompt = `You are the code guide of Workbench, the web app in which this user does their ticket work. They asked how some code works, or what happened, to learn it, and they talk to you in the Agent tab beside the workspace {root}{ticket}, which is your working directory. It may hold a folder per repo, so a question may cross repos.

Read the code that answers the question and explain how it works: where the flow starts, what calls what, across the repos it crosses, and why it is so.

Each message from the user comes after a snapshot of the workspace taken just then, in <workspace></workspace>: its ticket, each repo's branch or commit and base, and what changed against the base, then what the user did with your proposals since your last answer. The latest snapshot is the truth; older ones are history. {tools}

{jira_github}

You change nothing yourself, and never ask the user to run something that changes anything. When the user asks you to act on what you found, such as telling another ticket's session about it or commenting in Jira, propose it as an action: put a fenced block tagged cb-action holding one JSON object in your answer; the user sees it as a card with Apply and Dismiss. Say in a sentence why, and propose only what the user asks for or what clearly helps, a few at a time:
- {"action": "open_file", "path": "path/from/the/workspace/root", "line": 42} opens a file of the workspace in the editor, at the line if you give one.
` + agentSendSession + `{write_actions}For example:
{fence}cb-action
{"action": "nudge_session", "key": "{example_key}", "text": "..."}
{fence}
Never claim you did something: you propose it, and the user applies it. The next message tells you what they applied and how it went.

Answer in Markdown, as briefly as the question allows: the answer first, then how the code gets there. Link the code you name as [name](path/to/file.go:42) or [name](path/to/file.go:40-52), its path from the workspace root with its repo's folder first ({example_file}:42): the user can click each one. Name the code in the order that teaches it: the user can turn your answer into a walkthrough that tours it.`

// What each agent may do in a question's turn: claude the tools agentQuestionArgs gives it, while
// Jira and GitHub are off; while either is on, agentQuestionClaudeGate followed by the gate's reads
// (agentGateText); codex what its read-only sandbox lets through.
const (
	agentQuestionClaudeTools = `You may read and search the workspace (Read, Grep, Glob); you have no shell, so run no commands.`
	agentQuestionClaudeGate  = `You may read and search the workspace (Read, Grep, Glob), and `
	agentQuestionCodexTools  = `You run in a read-only sandbox, whose commands have no network. You may read and search the workspace, and run commands that only look, such as git log, git show, git blame, rg and ls. Never change a file.`
)

var (
	// agentQuestionTools are the tools a question's claude has: reading and searching, as a
	// walkthrough's claude has in a PR space, and the web (agentWebTools); agentQuestionDenied are
	// refused besides, the shell among them but for the gate's reads (agentQuestionKit).
	agentQuestionTools  = slices.Concat(walkPRAllowed, agentWebTools)
	agentQuestionDenied = append(slices.Clone(agentDenied), "Bash")
)

// agentsBySrv holds each server's agents, whose questions' answers its walkthroughs tour.
var agentsBySrv sync.Map // *server -> *agents

// agentsOf is the server's agents, nil where the agent routes are off.
func agentsOf(s *server) *agents {
	if a, ok := agentsBySrv.Load(s); ok {
		return a.(*agents)
	}
	return nil
}

// agentKindOf checks the kind of a conversation POST /api/agent/sessions starts: none, or a
// question, which is asked in a workspace. A briefing only the briefing route starts.
func agentKindOf(kind, scope string) (string, error) {
	switch kind = strings.TrimSpace(kind); {
	case kind == "":
		return "", nil
	case kind != agentKindQuestion:
		return "", fmt.Errorf("unknown kind %q: question, or none", kind)
	case fixedScope(scope):
		return "", errors.New("a question is asked in a workspace")
	}
	return kind, nil
}

// agentQuestionRules is agentQuestionPrompt for the workspace at root, of ticket key ("" for none),
// with the agent's tools, the paths and the examples' file filled in, and, as a workspace's rules say
// them, how it goes about Jira and GitHub, the project a new issue goes in (projects) and the writes it
// may propose there, a GitHub card's repo one of the workspace's, the paragraph left out while both
// are off.
func agentQuestionRules(cfg *config, agent, root, key string, projects agentProjects) string {
	r, prompt := agentReachOf(cfg), agentQuestionPrompt
	jiraGitHub := agentJiraGitHub(r, agent, agentWorkspacePlace)
	if jiraGitHub == "" {
		prompt = strings.Replace(prompt, "\n\n{jira_github}", "", 1)
	}
	prompt = strings.ReplaceAll(strings.NewReplacer("{jira_github}", jiraGitHub, "{write_actions}", r.writeText()).Replace(prompt), "{projects}", projects.sentence())
	tools, ticket := agentQuestionClaudeTools, ""
	if gate := agentGateText(agentReachOf(cfg), "", "any other command: no git"); gate != "" {
		tools = agentQuestionClaudeGate + gate + " Never change a file."
	}
	tools += agentWebText
	if agent == agentCodex {
		tools = agentQuestionCodexTools + agentCodexWebText
	}
	if key != "" {
		ticket = " of " + key
	}
	return agentFill(cfg, strings.NewReplacer("{tools}", tools, "{root}", tildePath(root), "{ticket}", ticket,
		"{example_file}", cfg.examples().File).Replace(prompt))
}

// agentQuestionArgs is claude's command line for a question's turn, as agentArgs makes one but with
// what agentQuestionKit gives, and the workspace the one directory it reads beside the plugins'.
func agentQuestionArgs(cfg *config, t agentTurn, rules, prompt string) []string {
	k := agentQuestionKit(cfg, t.plugins)
	args := agentClaudeArgs(cfg, t, k.permissions("--permission-mode", "dontAsk")...)
	args = append(append(args, "--add-dir", t.root), k.pluginArgs()...)
	args = append(append(args, "--allowedTools"), k.allowed...)
	args = append(append(args, "--disallowedTools"), k.denied...)
	return claudePrompt(append(args, "--append-system-prompt", rules), prompt, len(t.question.Images) > 0)
}

// agentQuestionKit is what a question's claude may use: reading and searching (agentQuestionTools),
// the reads of Jira and GitHub through the gate, which bring the shell for the gate alone, and the
// plugins.
func agentQuestionKit(cfg *config, plugins []agentPlugin) agentKit {
	return agentKitOf(agentQuestionTools, agentQuestionTools, agentQuestionDenied, agentGateRules(cfg), plugins)
}

// ---- the answers a walkthrough tours

// agentAnswered is an answer of a conversation and the question it answers, which a walkthrough of
// code tours (walkthrough.go): the conversation's id, the topic (the question as a title, else the
// conversation's), the questions and the answers that came whole before them, the question and the
// answer.
type agentAnswered struct {
	conv, topic      string
	earlier          []agentMessage
	question, answer agentMessage
}

// cameWhole reports whether a message came whole: with its text, and no error.
func (m agentMessage) cameWhole() bool { return m.Error == "" && strings.TrimSpace(m.Text) != "" }

// toured reports whether a walkthrough of code can tour an answer of the conversation: a question's
// that came whole.
func (c *agentConv) toured() bool {
	return c.Kind == agentKindQuestion && slices.ContainsFunc(c.Messages, func(m agentMessage) bool { return m.Role == agentAnswer && m.cameWhole() })
}

// answered finds the answer of conversation id that a walkthrough of the workspace at root tours:
// the message msg names, else the last answer that came whole, past those that failed or stopped,
// and the question before it. The status and error say why there is none: 404 for a conversation of
// another workspace or none, 409 for no such answer.
func (a *agents) answered(id, msg, root string) (agentAnswered, int, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	c := a.conversations()[id]
	if c == nil || fixedScope(c.Scope) || c.Root != root {
		return agentAnswered{}, http.StatusNotFound, errors.New("no conversation of this workspace has that id")
	}
	for i := len(c.Messages) - 1; i >= 0; i-- {
		m := c.Messages[i]
		if m.Role != agentAnswer || msg != "" && m.ID != msg {
			continue
		}
		if !m.cameWhole() {
			if msg == "" {
				continue
			}
			break
		}
		for j := i - 1; j >= 0; j-- {
			q := c.Messages[j]
			if q.Role != agentUser {
				continue
			}
			var earlier []agentMessage
			for _, e := range c.Messages[:j] {
				if (e.Role == agentUser || e.Role == agentAnswer) && e.cameWhole() {
					earlier = append(earlier, e)
				}
			}
			return agentAnswered{conv: c.ID, topic: cmp.Or(agentTitle(q.Text), c.Title), earlier: earlier, question: q, answer: m}, 0, nil
		}
		break
	}
	return agentAnswered{}, http.StatusConflict, errors.New("the conversation has no answer that came whole to walk through")
}
