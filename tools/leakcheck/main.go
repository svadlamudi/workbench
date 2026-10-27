// Command leakcheck keeps terms that must not be published out of a repository. It checks the files
// of a tree, or every commit a push would add, against a deny-list kept outside the repository, and
// fails closed: no deny-list, or one it cannot read, is an error.
//
//	go run ./tools/leakcheck tree [-root DIR] [-denylist PATH]
//	go run ./tools/leakcheck push [-root DIR] [-denylist PATH] REMOTE URL
//
// Push mode is git's pre-push hook (.githooks/pre-push, which make hooks installs): git passes the
// remote and its URL and writes the refs being pushed on stdin. The deny-list folder is -denylist,
// else $WORKBENCH_DENYLIST, else ~/.config/workbench/leakcheck; either may also name the deny-list
// file itself, whose folder then holds the other two:
//
//   - deny.txt: one RE2 pattern per line, (?i) for case-insensitive; a line whose first non-blank
//     character is # is a comment. Patterns are numbered from 1 in file order. A line !PATTERN
//     allows: a match that lies inside a match of an allow pattern on the same line, or in the same
//     commit field, is not reported.
//   - exclude.txt (optional): third-party paths, one slash path or glob per line ('**' any depth,
//     '*' and '?' within a path element, a plain path also everything under it). Their contents are
//     not read; their paths are.
//   - images-reviewed.txt (optional): "<sha256> <path> <note>" lines. An image (png, jpg, jpeg, gif,
//     webp, webm, mp4) passes only once the sha256 of its contents is listed there.
//
// Tree mode reads every file git ls-files -co --exclude-standard lists when DIR is the top of a git
// work tree, else every file under DIR but those under .git and node_modules and those its .gitignore
// names: its path, each line of a text file, each printable run of 6 or more bytes of a binary file
// (a NUL in its first 8000 bytes), and an image's sha256. Push mode reads each commit the push would add (those the remote does not
// have, as its remote-tracking branches tell for a new branch): its message, its author's and
// committer's name and email, each a field of its own, and its whole tree, as tree mode reads files;
// the name each pushed ref takes on the remote; and a pushed annotated tag's tagger and message.
//
// Exit status: 0 clean, 1 a match or an image not reviewed, 2 a setup error.
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const usage = `usage: go run ./tools/leakcheck tree [-root DIR] [-denylist PATH]
       go run ./tools/leakcheck push [-root DIR] [-denylist PATH] REMOTE URL   (git's pre-push hook)

-denylist is the folder of deny.txt, exclude.txt and images-reviewed.txt, or its deny.txt
(default $WORKBENCH_DENYLIST, else ~/.config/workbench/leakcheck). Exit status: 0 clean,
1 a match or an image not reviewed, 2 a setup error. go doc ./tools/leakcheck tells more.
`

var sha256Hex = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)

// pattern is a deny pattern and its number in deny.txt.
type pattern struct {
	n  int
	re *regexp.Regexp
}

// lists are the deny-list folder's three files.
type lists struct {
	dir      string
	deny     []pattern
	allow    []*regexp.Regexp
	exclude  []*regexp.Regexp
	reviewed map[string]bool
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr, os.Getenv))
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer, getenv func(string) string) int {
	if len(args) == 0 {
		fmt.Fprint(stderr, usage)
		return 2
	}
	mode := args[0]
	if mode == "help" || mode == "-h" || mode == "-help" || mode == "--help" {
		fmt.Fprint(stdout, usage)
		return 0
	}
	flags := flag.NewFlagSet("leakcheck "+mode, flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	root := flags.String("root", ".", "")
	denylist := flags.String("denylist", "", "")
	err := flags.Parse(args[1:])
	switch {
	case errors.Is(err, flag.ErrHelp):
		fmt.Fprint(stdout, usage)
		return 0
	case err != nil:
		fmt.Fprintf(stderr, "leakcheck: %v\n%s", err, usage)
		return 2
	}
	var check func(*lists) (*report, error)
	switch {
	case mode == "tree" && flags.NArg() == 0:
		check = func(l *lists) (*report, error) { return l.checkTree(*root) }
	case mode == "push" && flags.NArg() == 2:
		check = func(l *lists) (*report, error) { return l.checkPush(*root, flags.Arg(0), stdin) }
	default:
		fmt.Fprint(stderr, usage)
		return 2
	}
	l, err := loadLists(*denylist, getenv)
	if err != nil {
		fmt.Fprintf(stderr, "leakcheck: %v\n", err)
		return 2
	}
	r, err := check(l)
	if err != nil {
		fmt.Fprintf(stderr, "leakcheck: %v\n", err)
		return 2
	}
	r.print(stdout, stderr, l.dir)
	if r.clean() {
		return 0
	}
	return 1
}

// loadLists reads the deny-list folder that path names (see the package comment): deny.txt must be
// there and hold a pattern; the other two may be missing.
func loadLists(path string, getenv func(string) string) (*lists, error) {
	if path == "" {
		path = getenv("WORKBENCH_DENYLIST")
	}
	if path == "" {
		home := getenv("HOME")
		if home == "" {
			return nil, errors.New("HOME is not set: name the deny-list folder with -denylist or WORKBENCH_DENYLIST")
		}
		path = filepath.Join(home, ".config", "workbench", "leakcheck")
	}
	l := &lists{dir: path, reviewed: map[string]bool{}}
	denyFile := filepath.Join(path, "deny.txt")
	if info, err := os.Stat(path); err == nil && !info.IsDir() {
		l.dir, denyFile = filepath.Dir(path), path
	}
	data, err := os.ReadFile(denyFile)
	if err != nil {
		return nil, fmt.Errorf("no deny-list: %w (name its folder with -denylist or WORKBENCH_DENYLIST)", err)
	}
	if err := l.parseDeny(denyFile, string(data)); err != nil {
		return nil, err
	}
	if err := l.parseExclude(filepath.Join(l.dir, "exclude.txt")); err != nil {
		return nil, err
	}
	if err := l.parseReviewed(filepath.Join(l.dir, "images-reviewed.txt")); err != nil {
		return nil, err
	}
	return l, nil
}

func (l *lists) parseDeny(file, data string) error {
	for i, line := range strings.Split(data, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		src, allow := strings.CutPrefix(line, "!")
		re, err := regexp.Compile(src)
		switch {
		case err != nil:
			return fmt.Errorf("%s:%d: %w", file, i+1, err)
		case src == "":
			return fmt.Errorf("%s:%d: an allow line without a pattern", file, i+1)
		case allow:
			l.allow = append(l.allow, re)
		case re.MatchString(""):
			return fmt.Errorf("%s:%d: %s matches the empty text, so it would match everywhere", file, i+1, src)
		default:
			l.deny = append(l.deny, pattern{n: len(l.deny) + 1, re: re})
		}
	}
	if len(l.deny) == 0 {
		return fmt.Errorf("%s holds no deny pattern", file)
	}
	return nil
}

func (l *lists) parseExclude(file string) error {
	data, err := readOptional(file)
	if err != nil {
		return err
	}
	for i, line := range strings.Split(data, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		re, err := globRegexp(strings.Trim(line, "/"))
		if err != nil {
			return fmt.Errorf("%s:%d: %w", file, i+1, err)
		}
		l.exclude = append(l.exclude, re)
	}
	return nil
}

func (l *lists) parseReviewed(file string) error {
	data, err := readOptional(file)
	if err != nil {
		return err
	}
	for i, line := range strings.Split(data, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 || strings.HasPrefix(fields[0], "#") {
			continue
		}
		if !sha256Hex.MatchString(fields[0]) {
			return fmt.Errorf("%s:%d: %q is no sha256", file, i+1, fields[0])
		}
		l.reviewed[strings.ToLower(fields[0])] = true
	}
	return nil
}

// readOptional answers a file's contents, or "" when there is no such file.
func readOptional(file string) (string, error) {
	data, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	return string(data), err
}

// globRegexp turns a line of exclude.txt into a regexp on slash paths: '**' crosses folders, '*' and
// '?' stay within one, and a plain path also matches everything under it.
func globRegexp(glob string) (*regexp.Regexp, error) {
	var b strings.Builder
	b.WriteString("^")
	for i := 0; i < len(glob); i++ {
		switch {
		case strings.HasPrefix(glob[i:], "**/"):
			b.WriteString("(?:.*/)?")
			i += 2
		case strings.HasPrefix(glob[i:], "**"):
			b.WriteString(".*")
			i++
		case glob[i] == '*':
			b.WriteString("[^/]*")
		case glob[i] == '?':
			b.WriteString("[^/]")
		default:
			b.WriteString(regexp.QuoteMeta(glob[i : i+1]))
		}
	}
	if !strings.ContainsAny(glob, "*?") {
		b.WriteString("(?:/.*)?")
	}
	b.WriteString("$")
	return regexp.Compile(b.String())
}

func (l *lists) excluded(file string) bool {
	for _, re := range l.exclude {
		if re.MatchString(file) {
			return true
		}
	}
	return false
}
