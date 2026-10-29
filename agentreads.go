//go:build darwin || linux

package main

import (
	"cmp"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
)

// The reads of Jira and GitHub that every claude agent with tools may run while each is on (the
// board's and the Today page's beside the ticket tool's reads, agentAllowed; agentKitOf): twg's
// commands that only read (agentJiraReads, none of them a write by twg help describe) and gh's
// (agentGitHubReads). The agent runs neither program itself, only Workbench's gate, the running
// binary's agent-read (runAgentRead):
// <workbench> agent-read twg <read words> [options], or gh. Claude gets the gate with each read's
// program and words as the Bash rule of a prefix, any arguments after it (agentReadRules), and no
// rule runs twg or gh. A rule matches a
// command's text, which the shell then turns into the words the program gets, joining what quotes and
// backslashes split (--output-f'il'e, --output-fil\e) and expanding braces, so that no rule over the
// text can tell which options a read will take; the gate checks those words themselves, after the
// shell, and runs the read with exactly them, or refuses it in a line and runs nothing. It takes a
// read's words first, then only the options that read takes and that only read or shape what it
// prints (agentRead.options, from twg's embedded source and gh's help), parsed as the program parses
// them: Commander's for twg, pflag's for gh, with a value after = or in the next word, a short option's
// value glued to it, short flags grouped. It refuses any other option however spelled, abbreviated
// too, so twg's --output-file (an option of its root that its help hides and every command takes,
// which writes the answer to the file it names), --save-jqlto-user-history, the options that take a
// read's input as raw JSON, and those that pick another login, site or address, and gh's --web, -w,
// grouped or not, and --watch; a repository or a pull request gh would read from another host, which
// it takes as HOST/OWNER/REPO, a URL or git@HOST:OWNER/REPO for a repository and as its URL for a pull
// request: the gate takes a repository as OWNER/REPO alone, in --repo and as gh repo view's operand,
// and a pull request by its number or branch (agentRepo, agentPR); a value in a word of its own that
// starts with a hyphen, which twg's own scans of its arguments, made before Commander parses them,
// take for an option; a --, after which those scans still look; and more operands than the read
// takes, or any not of the shape it takes, an issue's key for twg jira workitem get, so that no second
// command follows the first. The deny rules
// (agentReadDenied) refuse, before the shell runs a command, what would write or run something else
// on the way: a > or a <( for a redirect or a process substitution, a $ and a backtick for
// substitutions and expansions. gh's browser has a control of its own besides: the agent's
// environment, and the gate's for gh, set GH_BROWSER to a command that opens nothing (agentNoBrowser).
// What a read writes where it alone picks stays: twg run by an agent keeps a JSON answer in a new
// folder of the temp dir unless --output-summary is none, and gh run view --log keeps a run's log in
// gh's cache. gh api is left out: its -f makes it a write. Codex has no such rules: its read-only
// sandbox keeps its commands off the network, the gate's too, so that it reads neither Jira nor GitHub.

// agentRead is a read the agent may run: the words of its command after the program, how its rules
// show it used, the options it takes besides those of its program (agentReadProgram.options), as
// agentOptions reads them, the most operands it takes (-1 for any number) and the shape of each, nil
// for any word.
type agentRead struct {
	words, usage, options string
	operands              int
	operand               *agentShape
}

// agentShape is the shape of a word a read takes, an operand or an option's value: what the read
// takes, as a refusal says it ({example_key} an issue key of the config's examples), and whether a
// word has the shape.
type agentShape struct {
	what  string
	match func(string) bool
}

// says is what the shape takes, as a refusal says it, example the example issue key.
func (s *agentShape) says(example string) string {
	return strings.ReplaceAll(s.what, "{example_key}", example)
}

// agentReadProgram is a program the gate runs reads of: its reads, the options each of them takes,
// why it refuses the options it knows to write, take raw input or ask elsewhere, and whether it parses
// as pflag does (gh), which drops the = of a short option's -x=value and takes a flag's =true or
// =false, or as Commander does (twg), which keeps the = in the value and takes no value for a flag.
type agentReadProgram struct {
	reads   []agentRead
	options string
	refused map[string]string
	pflag   bool
}

const (
	// agentReadCommand is the gate's subcommand: <workbench> agent-read twg|gh <read words> [options].
	agentReadCommand = "agent-read"
	// agentConfigEnv names, in the agent's environment, the config Workbench runs on, whose twg the
	// gate runs (agentConfigVar).
	agentConfigEnv = "WORKBENCH_CONFIG"
	// agentNoBrowser opens nothing for the agent's gh: its --web runs true, a command that does
	// nothing, instead of a browser.
	agentNoBrowser = "GH_BROWSER=true"
	// agentRawJSON is why the gate refuses the options that take a read's input as raw JSON, which
	// could ask for what its own options refuse, such as saving the JQL to the user's history.
	agentRawJSON = "it takes the read's input as raw JSON"
	// agentElsewhere is why it refuses the options of twg's root that pick whom or where twg asks.
	agentElsewhere = "it reads as another login or on another site"
)

var (
	// agentJiraReads are the twg commands the agent may run: issues found by key, JQL or words; what
	// a create needs (a type's fields with the values they allow, priorities among them, the types and
	// the link types); an issue's transitions, which name the statuses it can reach; boards, projects,
	// people, and who the user is. A search's words and a name are one argument, quoted.
	agentJiraReads = []agentRead{
		{"jira workitem get", "KEY… (--fields summary,status,description, --comments)",
			"--issue-id= --key= --comments --remote-links --full --fields= --field= --batch-concurrency= --strict", -1, agentIssue},
		{"jira workitem query", "--jql '<JQL>' (--fields summary,status, -n 20)", "--jql= --fields= -n,--limit= --first= --after= --before= --last=", 1, nil},
		{"jira workitem search", "'<words>'", "--fields= -n,--limit= --first= --after=", 1, nil},
		{"jira workitem field create-metadata", "--space PROJECT --type TYPE", "--space= --type=", 0, nil},
		{"jira workitem types query", "--project PROJECT", "--project= --project-key= --project-id= --issue= --level= --first= -n,--limit=", 0, nil},
		{"jira workitem transitions query", "--id KEY", "--id=", 0, nil},
		{"jira workitem link-types query", "", "--first= --after= --before= --last=", 0, nil},
		{"jira board query", "--project PROJECT", "--project= --project-ari= --issue= --name= --type= --filter-id= --start-at= --max-results=", 0, nil},
		{"jira space get", "PROJECT", "", 1, nil},
		{"user search", "'<name>'", "--name= --query= --email= --account-id= --compact --include-slack -n,--limit=", 1, nil},
		{"whoami", "", "", 0, nil},
	}
	// agentGitHubReads are the gh commands it may run: pull requests, their checks and diffs, the
	// workflow runs, a search of pull requests and a repository; each names a repository as OWNER/REPO
	// and a pull request by its number or branch, never with a host or by its URL. -w is never one:
	// --web elsewhere, it is run list's --workflow, which the agent spells out.
	agentGitHubReads = []agentRead{
		{"pr view", "N -R OWNER/REPO (--json fields, --comments)", "-R,--repo=OWNER/REPO -c,--comments --json= -q,--jq= -t,--template=", 1, agentPR},
		{"pr list", "-R OWNER/REPO (--author, --search)",
			"-R,--repo=OWNER/REPO --app= -a,--assignee= -A,--author= -B,--base= -d,--draft -H,--head= -l,--label= -L,--limit= -S,--search= -s,--state= --json= -q,--jq= -t,--template=", 0, nil},
		{"pr checks", "N -R OWNER/REPO", "-R,--repo=OWNER/REPO --required --json= -q,--jq= -t,--template=", 1, agentPR},
		{"pr diff", "N -R OWNER/REPO (--name-only)", "-R,--repo=OWNER/REPO --name-only --patch --color= -e,--exclude=", 1, agentPR},
		{"pr status", "", "-R,--repo=OWNER/REPO -c,--conflict-status --json= -q,--jq= -t,--template=", 0, nil},
		{"run list", "-R OWNER/REPO (--branch, --workflow)",
			"-R,--repo=OWNER/REPO -a,--all -b,--branch= -c,--commit= --created= -e,--event= -L,--limit= -s,--status= -u,--user= --workflow= --json= -q,--jq= -t,--template=", 0, nil},
		{"run view", "RUN -R OWNER/REPO (--log-failed)",
			"-R,--repo=OWNER/REPO -a,--attempt= --exit-status -j,--job= --log --log-failed -v,--verbose --json= -q,--jq= -t,--template=", 1, nil},
		{"search prs", "'<query>'", "--app= --archived --assignee= --author= -B,--base= --checks= --closed= --commenter= --comments= --created= --draft " +
			"-H,--head= --interactions= --involves= --json= -q,--jq= --label= --language= -L,--limit= --locked --match= --mentions= --merged --merged-at= " +
			"--milestone= --no-assignee --no-label --no-milestone --no-project --order= --owner= --project= --reactions= -R,--repo=OWNER/REPO --review= " +
			"--review-requested= --reviewed-by= --sort= --state= --team-mentions= -t,--template= --updated= --visibility=", 1, nil},
		{"repo view", "OWNER/REPO", "-b,--branch= --json= -q,--jq= -t,--template=", 1, agentRepo},
	}
	// agentIssue is what twg jira workitem get takes for an issue: its key, its numeric ID or its
	// ARI; a refusal names the example key of the config the gate reads (agentShape.says).
	agentIssue = &agentShape{"issue keys such as {example_key}, IDs or ARIs",
		regexp.MustCompile(`^(?:[A-Z][A-Z0-9]+-[0-9]+|[0-9]+|ari:cloud:jira:[A-Za-z0-9._:/-]+)$`).MatchString}
	// agentRepo is a repository as gh's reads take it: OWNER/REPO, as Workbench's own writes take it
	// (ghRepo). gh takes HOST/OWNER/REPO, a URL and git@HOST:OWNER/REPO too, and reads from that host.
	agentRepo = &agentShape{"OWNER/REPO alone: a host or a URL would pick where the request goes", func(s string) bool {
		repo, err := ghRepo(s)
		return err == nil && repo == s
	}}
	// agentPR is a pull request as gh pr view, checks and diff take it: its number, or its branch. gh
	// takes its URL too, and reads from the URL's host; no word of this shape holds the colon a URL's
	// scheme ends with.
	agentPR = &agentShape{"a pull request's number or branch, its repo as -R OWNER/REPO: a URL would pick where the request goes",
		regexp.MustCompile(`^(?:#?[0-9]+|[A-Za-z0-9_][A-Za-z0-9._/-]*)$`).MatchString}
	// agentShapes are the shapes a read's options name for their values (agentOptions).
	agentShapes = map[string]*agentShape{"OWNER/REPO": agentRepo}
	// agentReadPrograms are the programs of the reads by the name the agent gives them. twg's reads all
	// take its root's options that pick the format and what of the answer it prints, and its summary,
	// which twg writes where it picks; its root's others ask elsewhere or write.
	agentReadPrograms = map[string]agentReadProgram{
		"twg": {agentJiraReads, "-o,--output=text|json|jsonl|yaml --output-summary[=none|stats|auto|inline] --select= --agent-fields= -h,--help", map[string]string{
			"--output-file":             "it writes the answer to the file it names",
			"--save-jqlto-user-history": "it saves the JQL to the user's history in Jira",
			"--variables-json":          agentRawJSON, "--issue-search-input": agentRawJSON, "--view-config-input": agentRawJSON, "--field-sets-input": agentRawJSON,
			"-e": "it sends the request, and the credentials, to another address", "--endpoint": "it sends the request, and the credentials, to another address",
			"-u": agentElsewhere, "--user": agentElsewhere, "-p": agentElsewhere, "--profile": agentElsewhere, "-s": agentElsewhere, "--site": agentElsewhere,
			"--cloud-id": agentElsewhere,
		}, false},
		"gh": {agentGitHubReads, "--help", map[string]string{
			"--web": "it opens a browser", "-w": "it opens a browser (in run list, write --workflow)", "--watch": "it waits on the checks",
		}, true},
	}
	// agentReadDenied are the Bash rules a turn with the reads refuses, whatever the rules above let
	// through: a redirect or a process substitution (>, <() and a substitution or an expansion ($ and a
	// backtick), which the shell acts on before the gate runs.
	agentReadDenied = []string{"Bash(*>*)", "Bash(*<(*)", "Bash(*$*)", "Bash(*`*)"}
)

func init() {
	subcommands[agentReadCommand] = runAgentRead
}

// agentOption is an option a read takes: its long name and its short one ("" for none), whether it
// takes a value, the next word's only when that does not start with a hyphen (optional, Commander's
// [value]), and the values it takes, its choices or those of its shape, any where it has neither.
type agentOption struct {
	long, short     string
	value, optional bool
	choices         []string
	shape           *agentShape
}

// agentOptions reads options as a read lists them, by both their names: --flag, -f,--flag for one
// with a short name too, --name= for one that takes a value, --name=a|b for one that takes these,
// --name=OWNER/REPO for one that takes the values of that shape (agentShapes), and --name[=a|b] for
// one whose value is optional.
func agentOptions(spec string) map[string]agentOption {
	out := map[string]agentOption{}
	for _, f := range strings.Fields(spec) {
		var o agentOption
		if short, long, ok := strings.Cut(f, ","); ok {
			o.short, f = short, long
		}
		if name, choices, ok := strings.Cut(f, "[="); ok {
			o.long, o.value, o.optional, o.choices = name, true, true, strings.Split(strings.TrimSuffix(choices, "]"), "|")
		} else if name, values, ok := strings.Cut(f, "="); ok {
			o.long, o.value, o.shape = name, true, agentShapes[values]
			if values != "" && o.shape == nil {
				o.choices = strings.Split(values, "|")
			}
		} else {
			o.long = f
		}
		out[o.long] = o
		if o.short != "" {
			out[o.short] = o
		}
	}
	return out
}

// runAgentRead is workbench agent-read, the gate through which the agent runs its reads (see the top
// of this file), reading the config Workbench runs on (agentReadConfig): a read it lets through runs in
// its place, its input, output and exit code the read's; one it refuses it says in a line why, exiting
// 2, and one it cannot run it says why, exiting 127.
func runAgentRead(args []string) int {
	cfg, cfgErr := agentReadConfig(os.Getenv)
	example := defaultExamples.IssueKey
	if cfgErr == nil {
		example = cfg.examples().IssueKey
	}
	program, err := agentReadCheck(args, example)
	if err != nil {
		fmt.Fprintln(os.Stderr, "agent-read: "+err.Error())
		return 2
	}
	name := program
	if program == "twg" {
		if cfgErr != nil {
			fmt.Fprintln(os.Stderr, "agent-read: cannot read the config: "+cfgErr.Error())
			return 127
		}
		name = cfg.twgCLI()
	}
	err = agentReadExec(name, args[1:])
	fmt.Fprintln(os.Stderr, "agent-read: "+err.Error())
	return 127
}

// agentReadConfig is the config Workbench runs on, as the agent's environment names it
// (agentConfigEnv), else the default config, read only.
func agentReadConfig(getenv func(string) string) (*config, error) {
	return readConfig(cmp.Or(getenv(agentConfigEnv), defaultConfigPath(getenv)))
}

// agentReadCheck checks the words the shell handed the gate: a program it runs reads of, one of the
// program's reads by its words, then the read's own options and operands, as the program would parse
// them. It returns the program, or why it refuses the read, in a line, an issue key such as example
// the example of one.
func agentReadCheck(args []string, example string) (string, error) {
	if len(args) == 0 {
		return "", errors.New("usage: agent-read twg|gh <read> [options]")
	}
	p, ok := agentReadPrograms[args[0]]
	if !ok {
		return "", fmt.Errorf("refused %q: it runs twg's and gh's reads alone", args[0])
	}
	for _, r := range p.reads {
		words := strings.Fields(r.words)
		if len(args) > len(words) && slices.Equal(args[1:1+len(words)], words) {
			return args[0], p.check(args[0]+" "+r.words, r, args[1+len(words):], example)
		}
	}
	n := slices.IndexFunc(args, func(a string) bool { return strings.HasPrefix(a, "-") })
	if n == 1 {
		return "", fmt.Errorf("refused %s: a read's words come before its options", args[1])
	}
	if n < 0 {
		n = len(args)
	}
	return "", fmt.Errorf("refused %q: not a read it runs", strings.Join(args[:min(n, 5)], " "))
}

// check checks the options and operands of the read r, which name names, as p parses them, an issue
// key such as example the example of one.
func (p agentReadProgram) check(name string, r agentRead, args []string, example string) error {
	opts := agentOptions(p.options + " " + r.options)
	operands := 0
	for i := 0; i < len(args); i++ {
		arg := args[i]
		// value takes the value of o, given as arg, from the next word, which may be missing at the
		// end, where the program says so, but never starts with a hyphen.
		value := func(o agentOption) error {
			if i+1 == len(args) {
				return nil
			}
			i++
			if strings.HasPrefix(args[i], "-") {
				return fmt.Errorf("refused %s %q: a value starting with - is taken for an option; join it: %s=%s", arg, args[i], o.long, args[i])
			}
			return o.accepts(arg, args[i], example)
		}
		switch {
		case arg == "--":
			return errors.New("refused --: what follows it would escape the check")
		case strings.HasPrefix(arg, "--"):
			flag, v, joined := strings.Cut(arg, "=")
			o, ok := opts[flag]
			switch {
			case !ok:
				return p.refuse(flag, flag, name)
			case joined && !o.value && !(p.pflag && agentBool(v)):
				return fmt.Errorf("refused %s: %s takes no value", arg, flag)
			case joined:
				if err := o.accepts(flag, v, example); err != nil {
					return err
				}
			case o.optional:
				if i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
					i++
					if err := o.accepts(arg, args[i], example); err != nil {
						return err
					}
				}
			case o.value:
				if err := value(o); err != nil {
					return err
				}
			}
		case strings.HasPrefix(arg, "-") && len(arg) > 1:
			if err := p.shorts(arg, opts, name, example, value); err != nil {
				return err
			}
		case strings.HasPrefix(arg, "-"):
			return errors.New("refused -: a read takes no -")
		case operands == r.operands && r.operands == 0:
			return fmt.Errorf("refused %q: %s takes no arguments", strings.Join(args[i:], " "), name)
		case operands == r.operands:
			return fmt.Errorf("refused %q: %s takes one argument; quote words as one, and run another read as a command of its own", strings.Join(args[i:], " "), name)
		case r.operand != nil && !r.operand.match(arg):
			return fmt.Errorf("refused %q: %s takes %s", arg, name, r.operand.says(example))
		default:
			operands++
		}
	}
	return nil
}

// shorts checks a word of short options, grouped as -abc: a flag lets the next letter be another
// option; one that takes a value ends the word, its value the rest of it (after an = with pflag, which
// takes a flag's =true too), else the next word (value).
func (p agentReadProgram) shorts(arg string, opts map[string]agentOption, name, example string, value func(agentOption) error) error {
	for j := 1; j < len(arg); j++ {
		flag, rest := "-"+arg[j:j+1], arg[j+1:]
		o, ok := opts[flag]
		if !ok {
			return p.refuse(flag, arg, name)
		}
		if v, joined := strings.CutPrefix(rest, "="); p.pflag && joined {
			if !o.value && !agentBool(v) {
				return fmt.Errorf("refused %s: %s takes no value", arg, flag)
			}
			return o.accepts(arg, v, example)
		}
		switch {
		case !o.value:
			continue
		case rest != "":
			return o.accepts(arg, rest, example)
		}
		return value(o)
	}
	return nil
}

// refuse says why the read name takes no option flag, which the word arg holds.
func (p agentReadProgram) refuse(flag, arg, name string) error {
	in := ""
	if arg != flag {
		in = " (in " + arg + ")"
	}
	if why, ok := p.refused[flag]; ok {
		return fmt.Errorf("refused %s%s: %s", flag, in, why)
	}
	return fmt.Errorf("refused %s%s: %s takes no such option", flag, in, name)
}

// accepts checks the value v that arg gives the option: one of its choices, or of its shape, where it
// has them, an issue key such as example the example of one.
func (o agentOption) accepts(arg, v, example string) error {
	switch {
	case o.choices != nil && !slices.Contains(o.choices, v):
		return fmt.Errorf("refused %s %q: %s takes %s", arg, v, o.long, strings.Join(o.choices, ", "))
	case o.shape != nil && !o.shape.match(v):
		return fmt.Errorf("refused %s %q: %s takes %s", arg, v, o.long, o.shape.says(example))
	}
	return nil
}

// agentBool is a flag's value as pflag takes it after an =.
func agentBool(v string) bool {
	return slices.Contains([]string{"true", "false", "1", "0", "t", "f", "T", "F", "TRUE", "FALSE", "True", "False"}, v)
}

// agentReadExec runs, in the gate's place, a read it let through, with exactly the words it was
// given: the program name as the PATH finds it (twg as the config Workbench runs on names it, gh), its
// GH_BROWSER a command that opens nothing. It returns only when it could not run the read.
func agentReadExec(name string, args []string) error {
	path, err := exec.LookPath(name)
	if err != nil {
		return err
	}
	env := slices.DeleteFunc(os.Environ(), func(kv string) bool { return strings.HasPrefix(kv, "GH_BROWSER=") })
	return syscall.Exec(path, append([]string{name}, args...), append(env, agentNoBrowser))
}

// agentGate is how the agent runs the gate: the running binary, by its absolute path, and agent-read;
// "" when the binary's path is unknown, which leaves the agent no reads.
func agentGate() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	return exe + " " + agentReadCommand
}

// agentConfigVar tells the agent's commands, the gate among them, the config Workbench runs on, at
// path, made absolute: they run in another directory.
func agentConfigVar(path string) string {
	if abs, err := filepath.Abs(path); err == nil && path != "" {
		path = abs
	}
	return agentConfigEnv + "=" + path
}

// agentReadRules are the Bash rules of the reads of what the agent reaches, each the gate
// (agentGate) with the read's program and words and any arguments, and twg whoami and gh pr status
// with none: twg's while Jira is on, gh's while GitHub is; none where the gate is unknown. No rule
// runs twg or gh itself.
func agentReadRules(gate string, reach agentReach) []string {
	if gate == "" {
		return nil
	}
	var out []string
	if reach.jira {
		for _, r := range agentJiraReads {
			out = append(out, "Bash("+gate+" twg "+r.words+":*)")
		}
	}
	if reach.github {
		for _, r := range agentGitHubReads {
			out = append(out, "Bash("+gate+" gh "+r.words+":*)")
		}
	}
	if reach.jira {
		out = append(out, "Bash("+gate+" twg whoami)")
	}
	if reach.github {
		out = append(out, "Bash("+gate+" gh pr status)")
	}
	return out
}

// agentBoardAllowed are the tools claude uses without asking in a turn about the board or beside the
// Today page: agentAllowed's, and the reads through the gate.
func agentBoardAllowed(cfg *config) []string {
	return append(agentAllowed(cfg.ticketCLI(), cfg.ticketReads()), agentReadRules(agentGate(), agentReachOf(cfg))...)
}

// agentBoardDenied are the tools refused in those turns: agentDenied's, and agentReadDenied.
func agentBoardDenied() []string {
	return slices.Concat(agentDenied, agentReadDenied)
}

// agentReadList names the reads for an agent's rules, each as the gate takes it after agent-read:
// program, words and usual arguments.
func agentReadList(program string, reads []agentRead) string {
	var out []string
	for _, r := range reads {
		out = append(out, strings.TrimSpace(program+" "+r.words+" "+r.usage))
	}
	return strings.Join(out, "; ")
}
