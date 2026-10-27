package main

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"sync"
)

// update is a line of what git writes a pre-push hook: the object pushed, the ref it goes to on the
// remote, and what that ref holds there now.
type update struct {
	local, remoteRef, remote string
}

// treeEntry is a file of a commit's tree: its object's type and id, and its path.
type treeEntry struct {
	kind, id, file string
}

// blobAt is a file of a commit, by its path and its blob's id.
type blobAt struct {
	file, blob string
}

// commitCheck is what push mode found in a commit: in its fields, message and paths; and the files
// its tree holds that no earlier commit of the push holds at the same path with the same contents.
type commitCheck struct {
	id       string
	findings []finding
	files    []blobAt
}

// catFile reads objects through one git cat-file --batch.
type catFile struct {
	cmd *exec.Cmd
	in  io.WriteCloser
	out *bufio.Reader
}

// checkPush reads what a push to remote adds (see the package comment), the updates on stdin.
func (l *lists) checkPush(root, remote string, stdin io.Reader) (*report, error) {
	updates, err := readUpdates(stdin)
	if err != nil {
		return nil, err
	}
	commits, tags, err := pushed(root, remote, updates)
	if err != nil {
		return nil, err
	}
	cat, err := startCatFile(root)
	if err != nil {
		return nil, err
	}
	defer cat.close()
	r := &report{
		read:    "read " + count(len(commits), "commit", "commits") + " of the push to " + remote,
		refusal: "push refused: rewrite those commits and refs without the terms",
	}
	for _, u := range updates {
		if !isZero(u.local) {
			r.findings = append(r.findings, l.fieldFindings(short(u.local), "ref", u.remoteRef)...)
		}
	}
	for _, tag := range tags {
		data, err := cat.read(tag)
		if err != nil {
			return nil, err
		}
		r.findings = append(r.findings, l.objectFindings(short(tag), data)...)
	}
	checks, blobs, skipped, err := l.checkCommits(root, cat, commits)
	if err != nil {
		return nil, err
	}
	contents, err := l.checkBlobs(cat, blobs)
	if err != nil {
		return nil, err
	}
	byBlob := make(map[string]content, len(blobs))
	for i, id := range blobs {
		byBlob[id] = contents[i]
	}
	for _, c := range checks {
		r.findings = append(r.findings, c.findings...)
		for _, f := range c.files {
			found := byBlob[f.blob]
			for _, hit := range found.findings {
				hit.commit, hit.file = c.id, f.file
				r.findings = append(r.findings, hit)
			}
			if l.unreviewed(f.file, found.sum) {
				r.images = append(r.images, image{commit: c.id, file: f.file, sum: found.sum})
			}
		}
	}
	r.skipped = skipped
	return r, nil
}

// checkCommits checks each commit's fields, message and paths, and answers the blobs of its whole
// tree still to be read: each blob once, a file holding one only the first time a commit holds it
// at that path, a file exclude.txt names never (counted in skipped instead).
func (l *lists) checkCommits(root string, cat *catFile, commits []string) ([]commitCheck, []string, int, error) {
	checks := make([]commitCheck, len(commits))
	seenPath, seenFile, seenBlob, skipped := map[string]bool{}, map[blobAt]bool{}, map[string]bool{}, map[string]bool{}
	var blobs []string
	for i, commit := range commits {
		c := &checks[i]
		c.id = short(commit)
		data, err := cat.read(commit)
		if err != nil {
			return nil, nil, 0, err
		}
		c.findings = l.objectFindings(c.id, data)
		entries, err := lsTree(root, commit)
		if err != nil {
			return nil, nil, 0, err
		}
		for _, e := range entries {
			if !seenPath[e.file] {
				seenPath[e.file] = true
				c.findings = append(c.findings, l.pathFindings(c.id, e.file)...)
			}
			f := blobAt{file: e.file, blob: e.id}
			switch {
			case e.kind != "blob" || seenFile[f]:
				continue
			case l.excluded(e.file):
				skipped[e.file] = true
				continue
			}
			seenFile[f] = true
			c.files = append(c.files, f)
			if !seenBlob[e.id] {
				seenBlob[e.id] = true
				blobs = append(blobs, e.id)
			}
		}
	}
	return checks, blobs, len(skipped), nil
}

// checkBlobs reads each blob through cat, one at a time, and checks the contents of as many at once
// as there are CPUs.
func (l *lists) checkBlobs(cat *catFile, blobs []string) ([]content, error) {
	contents := make([]content, len(blobs))
	data := make([][]byte, len(blobs))
	next := make(chan int, runtime.NumCPU())
	var wg sync.WaitGroup
	for range runtime.NumCPU() {
		wg.Go(func() {
			for i := range next {
				contents[i] = l.checkContent(data[i])
				data[i] = nil
			}
		})
	}
	var err error
	for i, id := range blobs {
		if data[i], err = cat.read(id); err != nil {
			break
		}
		next <- i
	}
	close(next)
	wg.Wait()
	return contents, err
}

// objectFindings checks a raw commit or tag object: the name and the email of its author and
// committer, or of its tagger, each a field of its own, and each line of its message.
func (l *lists) objectFindings(id string, data []byte) []finding {
	header, message, _ := strings.Cut(string(data), "\n\n")
	var found []finding
	for _, line := range strings.Split(header, "\n") {
		role, ident, _ := strings.Cut(line, " ")
		if role != "author" && role != "committer" && role != "tagger" {
			continue
		}
		name, email := splitIdent(ident)
		found = append(found, l.fieldFindings(id, role+" name", name)...)
		found = append(found, l.fieldFindings(id, role+" email", email)...)
	}
	for i, line := range strings.Split(strings.TrimSuffix(message, "\n"), "\n") {
		found = append(found, l.fieldFindings(id, "message:"+strconv.Itoa(i+1), line)...)
	}
	return found
}

func (l *lists) fieldFindings(id, place, text string) []finding {
	var found []finding
	for _, m := range l.matches(text) {
		f := m.finding(place, text)
		f.commit = id
		found = append(found, f)
	}
	return found
}

// splitIdent splits an identity header's value, "Name <email> 1700000000 +0100", into its name and
// email.
func splitIdent(ident string) (name, email string) {
	lt := strings.IndexByte(ident, '<')
	if lt < 0 {
		return strings.TrimSpace(ident), ""
	}
	gt := strings.IndexByte(ident[lt:], '>')
	if gt < 0 {
		return strings.TrimSpace(ident[:lt]), ident[lt+1:]
	}
	return strings.TrimSpace(ident[:lt]), ident[lt+1 : lt+gt]
}

func readUpdates(stdin io.Reader) ([]update, error) {
	var updates []update
	sc := bufio.NewScanner(stdin)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		switch len(f) {
		case 0:
		case 4:
			updates = append(updates, update{local: f[1], remoteRef: f[2], remote: f[3]})
		default:
			return nil, fmt.Errorf("pre-push input %q: want <local ref> <local object> <remote ref> <remote object>", sc.Text())
		}
	}
	return updates, sc.Err()
}

// pushed answers the commits the updates add to remote, oldest first, and the annotated tags they
// push. A branch the remote has adds the commits since its tip there; a new one, or one whose tip
// there is unknown here, those no remote-tracking branch of remote holds. Deleting a ref adds none.
func pushed(root, remote string, updates []update) (commits, tags []string, err error) {
	seen := map[string]bool{}
	for _, u := range updates {
		if isZero(u.local) {
			continue
		}
		kind, err := git(root, "cat-file", "-t", u.local)
		if err != nil {
			return nil, nil, err
		}
		if strings.TrimSpace(kind) == "tag" {
			tags = append(tags, u.local)
		}
		args := []string{"rev-list", "--reverse", u.local, "--not", "--remotes=" + remote}
		if !isZero(u.remote) && known(root, u.remote) {
			args[len(args)-1] = u.remote
		}
		out, err := git(root, args...)
		if err != nil {
			return nil, nil, err
		}
		for _, commit := range strings.Fields(out) {
			if !seen[commit] {
				seen[commit] = true
				commits = append(commits, commit)
			}
		}
	}
	return commits, tags, nil
}

func known(root, commit string) bool {
	_, err := git(root, "cat-file", "-e", commit+"^{commit}")
	return err == nil
}

// lsTree lists the whole tree of a commit.
func lsTree(root, commit string) ([]treeEntry, error) {
	out, err := git(root, "ls-tree", "-r", "-z", "--full-tree", commit)
	if err != nil {
		return nil, err
	}
	var entries []treeEntry
	for _, rec := range strings.Split(out, "\x00") {
		if rec == "" {
			continue
		}
		meta, file, ok := strings.Cut(rec, "\t")
		f := strings.Fields(meta)
		if !ok || len(f) != 3 {
			return nil, fmt.Errorf("git ls-tree %s: cannot read %q", commit, rec)
		}
		entries = append(entries, treeEntry{kind: f[1], id: f[2], file: file})
	}
	return entries, nil
}

func startCatFile(root string) (*catFile, error) {
	cmd := exec.Command("git", "-C", root, "cat-file", "--batch")
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("git cat-file: %w", err)
	}
	return &catFile{cmd: cmd, in: in, out: bufio.NewReader(out)}, nil
}

// read answers the contents of the object id names.
func (c *catFile) read(id string) ([]byte, error) {
	if _, err := fmt.Fprintln(c.in, id); err != nil {
		return nil, fmt.Errorf("git cat-file %s: %w", id, err)
	}
	header, err := c.out.ReadString('\n')
	if err != nil {
		return nil, fmt.Errorf("git cat-file %s: %w", id, err)
	}
	f := strings.Fields(header)
	if len(f) != 3 {
		return nil, fmt.Errorf("git cat-file %s: %s", id, strings.TrimSpace(header))
	}
	size, err := strconv.Atoi(f[2])
	if err != nil {
		return nil, fmt.Errorf("git cat-file %s: %s", id, strings.TrimSpace(header))
	}
	data := make([]byte, size+1)
	if _, err := io.ReadFull(c.out, data); err != nil {
		return nil, fmt.Errorf("git cat-file %s: %w", id, err)
	}
	return data[:size], nil
}

func (c *catFile) close() {
	c.in.Close()
	_ = c.cmd.Wait()
}

// git runs git in dir and answers what it writes to stdout; its error holds what it writes to stderr.
func git(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("git %s: %v: %s", strings.Join(args, " "), err, strings.TrimSpace(stderr.String()))
	}
	return string(out), nil
}

func isZero(id string) bool {
	return strings.Trim(id, "0") == ""
}

func short(id string) string {
	return id[:min(len(id), 7)]
}
