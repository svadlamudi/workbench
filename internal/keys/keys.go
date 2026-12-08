package keys

import (
	"errors"
	"fmt"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/svadlamudi/workbench/internal/fsx"
)

func GHName(s string) bool { return ghNameRe.MatchString(s) && s != "." && s != ".." }

// IsNoTicketKey reports a no-ticket key: nt- and a kebab-case slug, in lower case, short enough to
// name its session, and never Jira-shaped (nt-2026 reads as NT-2026).
func IsNoTicketKey(key string) bool {
	return len(key) <= MaxNoTicketKey && noTicketKeyRe.MatchString(key) && !JiraShapedNT.MatchString(key)
}

// LongerKeys are the known nt- keys that extend key by a hyphen, as nt-fix-login extends nt-fix: the
// names of their files in docs_dir start with key- too. A key is known by its brief, ledger entry or
// space. Jira keys have none.
func LongerKeys(key, docsDir, ticketsDir, spacesDir string) []string {
	if !IsNoTicketKey(key) {
		return nil
	}
	found := map[string]bool{}
	add := func(k string, ok bool) {
		if ok && k != key && strings.HasPrefix(k, key+"-") && IsNoTicketKey(k) {
			found[k] = true
		}
	}
	for _, name := range fsx.DirNames(docsDir) {
		add(strings.CutSuffix(name, BriefSuffix))
	}
	for _, name := range fsx.DirNames(ticketsDir) {
		add(strings.CutSuffix(name, ".json"))
	}
	for _, name := range fsx.DirNames(spacesDir) {
		add(name, true)
	}
	return slices.Sorted(maps.Keys(found))
}

// PRParts takes a PR address ValidPRURL accepted apart.
func PRParts(raw string) (host, owner, repo string, number int) {
	u, _ := url.Parse(raw)
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	number, _ = strconv.Atoi(parts[3])
	return strings.ToLower(u.Hostname()), parts[0], parts[1], number
}

// RepoSlug turns a remote URL into gh's [HOST/]OWNER/REPO: git@github.com:o/r.git,
// ssh://git@github.com/o/r and https://github.com/o/r.git all give o/r, and another host keeps its
// name, ghe.example.com/o/r. Credentials in the URL are dropped.
func RepoSlug(remote string) (string, error) {
	remote = strings.TrimSpace(remote)
	var host, path string
	if u, err := url.Parse(remote); err == nil && u.Host != "" {
		switch u.Scheme {
		case "https", "http", "ssh", "git", "git+ssh", "ssh+git":
		default:
			return "", errNotGitHub
		}
		host, path = u.Hostname(), u.Path
	} else {
		// scp-like: [user@]host:path, where a local path has a slash before any colon.
		h, p, ok := strings.Cut(remote, ":")
		if !ok || h == "" || strings.Contains(h, "/") {
			return "", errNotGitHub
		}
		host, path = h[strings.LastIndexByte(h, '@')+1:], p
	}
	path = strings.TrimSuffix(strings.Trim(path, "/"), ".git")
	owner, repo, ok := strings.Cut(path, "/")
	if !ok || !GHName(owner) || !GHName(repo) || host == "" {
		return "", errNotGitHub
	}
	switch host = strings.ToLower(host); host {
	case "github.com", "www.github.com", "ssh.github.com":
		return owner + "/" + repo, nil
	}
	return host + "/" + owner + "/" + repo, nil
}

// SafeKey reports whether a ticket key can name a file or directory without leaving its dir.
func SafeKey(key string) bool {
	return key != "" && key != "." && key != ".." && !strings.ContainsAny(key, "/\\\x00")
}

// ValidPRURL accepts the web address of a pull request, https://<host>/<owner>/<repo>/pull/<n>.
func ValidPRURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil && u.RawQuery == "" &&
		u.Fragment == "" && prPathRe.MatchString(u.Path)
}

const BriefSuffix = "-brief.md"

const DashExited = "exited"

const DashIdle = "idle"

var DashKeyRe = regexp.MustCompile(`\b[A-Z][A-Z0-9]+-[0-9]+\b`)

const DashStarting = "starting"

const DashWaiting = "waiting"

const DashWorking = "working"

var errNotGitHub = errors.New("not a GitHub remote")

var ghNameRe = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

var JiraKeyRe = regexp.MustCompile(`^[A-Z][A-Z0-9]+-[0-9]+$`)

// JiraShapedNT is the nt- keys a case-insensitive file system or a Jira-key match takes for the
// Jira issue NT-<n>.
var JiraShapedNT = regexp.MustCompile(`^nt-[0-9]+$`)

// MaxNoTicketKey leaves room for a ticket key's session names in tmux's 64 characters: <key>-<n>
// with n of up to six digits, and <key>-claude as they were before. Jira keys keep to it too.
const MaxNoTicketKey = 64 - len("-999999")

// NoAutoUpdate keeps oh-my-zsh, where the login shell runs it, from asking to update and so
// swallowing an agent's start.
const NoAutoUpdate = "DISABLE_AUTO_UPDATE=true"

var noTicketKeyRe = regexp.MustCompile(`^nt-[a-z0-9]+(?:-[a-z0-9]+)*$`)

var prPathRe = regexp.MustCompile(`^/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/pull/[0-9]+$`)

// ReviewAuto is the review effort the ticket operation picks itself, as none does.
const ReviewAuto = "auto"

// PlanAuto is the plan effort the ticket operation picks itself, as none does.
const PlanAuto = "auto"

// PlannerSession is the planner of a ticket session that drafts its plan itself, as none does.
const PlannerSession = "session"

const SessionClaude = "claude"

const SessionCodex = "codex"

const SessionShell = "shell"

const StatusAwaitingReview = "awaiting-review"

const StatusDone = "done"

const StatusImplementing = "implementing"

const StatusInReview = "in-review"

const StatusMerged = "merged"

const StatusPROpen = "pr-open" // draft PRs open

const StatusParked = "parked"

const StatusResearch = "research"

const StatusTodo = "todo" // not started, or back in the backlog

const StatusVerifying = "verifying"

// TicketKeyRe is the keys the routes accept: one file name in the ledger dir.
var TicketKeyRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

// GHRepo checks a repository: OWNER/NAME, on github.com, in GitHub's shapes.
func GHRepo(s string) (string, error) {
	s = strings.TrimSpace(s)
	owner, name, ok := strings.Cut(s, "/")
	if !ok || !GHLoginRe.MatchString(owner) || !ghRepoNameRe.MatchString(name) || name == "." || name == ".." {
		return "", fmt.Errorf("repo %q is not a GitHub repository, OWNER/NAME", s)
	}
	return s, nil
}

// GHLoginRe is a GitHub account's login, a repository's owner or a reviewer: letters, digits and
// hyphens, 39 at most, a letter or a digit first.
var GHLoginRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}$`)

// ghRepoNameRe is a repository's name: letters, digits, dots, underscores and hyphens, 100 at most.
var ghRepoNameRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,100}$`)
