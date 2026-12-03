package main

import (
	"errors"
	"fmt"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

func ghName(s string) bool { return ghNameRe.MatchString(s) && s != "." && s != ".." }

// isNoTicketKey reports a no-ticket key: nt- and a kebab-case slug, in lower case, short enough to
// name its session, and never Jira-shaped (nt-2026 reads as NT-2026).
func isNoTicketKey(key string) bool {
	return len(key) <= maxNoTicketKey && noTicketKeyRe.MatchString(key) && !jiraShapedNT.MatchString(key)
}

// longerKeys are the known nt- keys that extend key by a hyphen, as nt-fix-login extends nt-fix: the
// names of their files in docs_dir start with key- too. A key is known by its brief, ledger entry or
// space. Jira keys have none.
func longerKeys(key, docsDir, ticketsDir, spacesDir string) []string {
	if !isNoTicketKey(key) {
		return nil
	}
	found := map[string]bool{}
	add := func(k string, ok bool) {
		if ok && k != key && strings.HasPrefix(k, key+"-") && isNoTicketKey(k) {
			found[k] = true
		}
	}
	for _, name := range dirNames(docsDir) {
		add(strings.CutSuffix(name, briefSuffix))
	}
	for _, name := range dirNames(ticketsDir) {
		add(strings.CutSuffix(name, ".json"))
	}
	for _, name := range dirNames(spacesDir) {
		add(name, true)
	}
	return slices.Sorted(maps.Keys(found))
}

// prParts takes a PR address validPRURL accepted apart.
func prParts(raw string) (host, owner, repo string, number int) {
	u, _ := url.Parse(raw)
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	number, _ = strconv.Atoi(parts[3])
	return strings.ToLower(u.Hostname()), parts[0], parts[1], number
}

// repoSlug turns a remote URL into gh's [HOST/]OWNER/REPO: git@github.com:o/r.git,
// ssh://git@github.com/o/r and https://github.com/o/r.git all give o/r, and another host keeps its
// name, ghe.example.com/o/r. Credentials in the URL are dropped.
func repoSlug(remote string) (string, error) {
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
	if !ok || !ghName(owner) || !ghName(repo) || host == "" {
		return "", errNotGitHub
	}
	switch host = strings.ToLower(host); host {
	case "github.com", "www.github.com", "ssh.github.com":
		return owner + "/" + repo, nil
	}
	return host + "/" + owner + "/" + repo, nil
}

// safeKey reports whether a ticket key can name a file or directory without leaving its dir.
func safeKey(key string) bool {
	return key != "" && key != "." && key != ".." && !strings.ContainsAny(key, "/\\\x00")
}

// validPRURL accepts the web address of a pull request, https://<host>/<owner>/<repo>/pull/<n>.
func validPRURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil && u.RawQuery == "" &&
		u.Fragment == "" && prPathRe.MatchString(u.Path)
}

const briefSuffix = "-brief.md"

const dashExited = "exited"

const dashIdle = "idle"

var dashKeyRe = regexp.MustCompile(`\b[A-Z][A-Z0-9]+-[0-9]+\b`)

const dashStarting = "starting"

const dashWaiting = "waiting"

const dashWorking = "working"

var errNotGitHub = errors.New("not a GitHub remote")

var ghNameRe = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

var jiraKeyRe = regexp.MustCompile(`^[A-Z][A-Z0-9]+-[0-9]+$`)

// jiraShapedNT is the nt- keys a case-insensitive file system or a Jira-key match takes for the
// Jira issue NT-<n>.
var jiraShapedNT = regexp.MustCompile(`^nt-[0-9]+$`)

// maxNoTicketKey leaves room for a ticket key's session names in tmux's 64 characters: <key>-<n>
// with n of up to six digits, and <key>-claude as they were before. Jira keys keep to it too.
const maxNoTicketKey = 64 - len("-999999")

// noAutoUpdate keeps oh-my-zsh, where the login shell runs it, from asking to update and so
// swallowing an agent's start.
const noAutoUpdate = "DISABLE_AUTO_UPDATE=true"

var noTicketKeyRe = regexp.MustCompile(`^nt-[a-z0-9]+(?:-[a-z0-9]+)*$`)

var prPathRe = regexp.MustCompile(`^/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/pull/[0-9]+$`)

// reviewAuto is the review effort the ticket operation picks itself, as none does.
const reviewAuto = "auto"

const sessionClaude = "claude"

const sessionCodex = "codex"

const sessionShell = "shell"

const statusAwaitingReview = "awaiting-review"

const statusDone = "done"

const statusImplementing = "implementing"

const statusInReview = "in-review"

const statusMerged = "merged"

const statusPROpen = "pr-open" // draft PRs open

const statusParked = "parked"

const statusResearch = "research"

const statusTodo = "todo" // not started, or back in the backlog

const statusVerifying = "verifying"

// ticketKeyRe is the keys the routes accept: one file name in the ledger dir.
var ticketKeyRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

// ghRepo checks a repository: OWNER/NAME, on github.com, in GitHub's shapes.
func ghRepo(s string) (string, error) {
	s = strings.TrimSpace(s)
	owner, name, ok := strings.Cut(s, "/")
	if !ok || !ghLoginRe.MatchString(owner) || !ghRepoNameRe.MatchString(name) || name == "." || name == ".." {
		return "", fmt.Errorf("repo %q is not a GitHub repository, OWNER/NAME", s)
	}
	return s, nil
}

// ghLoginRe is a GitHub account's login, a repository's owner or a reviewer: letters, digits and
// hyphens, 39 at most, a letter or a digit first.
var ghLoginRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}$`)

// ghRepoNameRe is a repository's name: letters, digits, dots, underscores and hyphens, 100 at most.
var ghRepoNameRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,100}$`)
