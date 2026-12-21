package server

import (
	"bufio"
	"bytes"
	"context"
	"io/fs"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	lsppkg "github.com/svadlamudi/workbench/internal/lsp"
	"github.com/svadlamudi/workbench/internal/memo"
)

const (
	reindexInterval  = 60 * time.Second
	projectIdleLimit = 30 * time.Minute
)

var generatedRe = regexp.MustCompile(`(?m)^// Code generated .* DO NOT EDIT\.$`)

type entry struct {
	Name    string `json:"name"`
	Dir     bool   `json:"dir,omitempty"`
	Ignored bool   `json:"ignored,omitempty"`
	Reason  string `json:"reason,omitempty"`
	Branch  string `json:"branch,omitempty"`
	Dirty   bool   `json:"dirty,omitempty"`
}

type gitInfo struct {
	Branch string
	Dirty  bool
}

type genCache struct {
	stat lsppkg.FileStat
	gen  bool
}

type Project struct {
	Cfg *config.ProjectConfig `json:"-"`
	Srv *Server               `json:"-"`

	Mu       sync.RWMutex       `json:"-"`
	dirs     map[string][]entry // rel dir ("" = root) -> children
	files    []string           // non-ignored rel file paths
	stats    map[string]lsppkg.FileStat
	gen      map[string]genCache
	state    string // "indexing" | "ready" | "error: ..."
	version  int
	indexing bool
	kick     chan struct{}
	lsp      *lsppkg.LSPClient
	lspMu    sync.Mutex
	stopped  chan struct{}
	started  sync.Once
	usedMu   sync.Mutex
	used     time.Time
	Git      map[string]gitInfo `json:"-"` // rel dir of each repo root ("" = project root)
	flightMu sync.Mutex
	flights  map[string]*changesFlight // SharedChanges's reads, by base
	kept     memo.Memo[repoPart]       // each repo's part of a change set, by what it was read from (keptRepoChanges)
}

func NewProject(cfg *config.ProjectConfig, srv *Server) *Project {
	p := &Project{Cfg: cfg, Srv: srv, dirs: map[string][]entry{}, stats: map[string]lsppkg.FileStat{}, gen: map[string]genCache{}, state: "not indexed", kick: make(chan struct{}, 1), stopped: make(chan struct{})}
	return p
}

// StartIndexing starts background indexing the first time the project is used, so
// discovered projects cost nothing until opened.
func (p *Project) StartIndexing() {
	p.touch()
	p.started.Do(func() { go p.indexLoop() })
}

func (p *Project) rootGit() gitInfo {
	p.Mu.RLock()
	defer p.Mu.RUnlock()
	return p.Git[""]
}

func (p *Project) Stop() {
	close(p.stopped)
	p.lspMu.Lock()
	if p.lsp != nil {
		p.lsp.Shutdown()
		p.lsp = nil
	}
	p.lspMu.Unlock()
}

func (p *Project) reindex() {
	select {
	case p.kick <- struct{}{}:
	default:
	}
}

// indexLoop re-indexes periodically while the project is in use. The interval grows
// with index cost (a 30k-file tree takes seconds), and unused projects stop until touched again.
func (p *Project) indexLoop() {
	for {
		start := time.Now()
		p.Index()
		wait := max(reindexInterval, 10*time.Since(start))
		for {
			select {
			case <-p.stopped:
				return
			case <-p.kick:
			case <-time.After(wait):
				if time.Since(p.LastUsed()) > projectIdleLimit {
					wait = time.Minute
					continue
				}
			}
			break
		}
	}
}

func (p *Project) touch() {
	p.usedMu.Lock()
	p.used = time.Now()
	p.usedMu.Unlock()
}

func (p *Project) LastUsed() time.Time {
	p.usedMu.Lock()
	defer p.usedMu.Unlock()
	return p.used
}

func (p *Project) Index() {
	start := time.Now()
	root := p.Cfg.Path
	if fi, err := os.Stat(root); err != nil || !fi.IsDir() {
		p.Mu.Lock()
		p.state = "error: not a directory"
		p.Mu.Unlock()
		return
	}
	p.Mu.Lock()
	if p.version == 0 {
		p.state = "indexing"
	}
	oldGen, oldStats := p.gen, p.stats
	p.Mu.Unlock()
	p.Mu.RLock()
	p.Mu.RUnlock()
	dirs := map[string][]entry{}
	stats := map[string]lsppkg.FileStat{}
	gen := map[string]genCache{}
	var files []string
	gitIgnored := map[string]bool{} // rel path (dirs without trailing slash) -> ignored
	gits := map[string]gitInfo{}
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(root, path)
		if rel == "." {
			rel = ""
		}
		if !d.IsDir() {
			return nil
		}
		if rel != "" && (gitpkg.AlwaysSkip[d.Name()] || gitIgnored[rel]) {
			return filepath.SkipDir
		}
		if _, err := os.Lstat(filepath.Join(path, ".git")); err == nil {
			if _, ok := gits[rel]; !ok {
				gits[rel] = gitStatus(path)
			}
			for _, ig := range gitIgnoredPaths(path) {
				gitIgnored[filepath.Join(rel, ig)] = true
			}
		}
		ents, err := os.ReadDir(path)
		if err != nil {
			return nil
		}
		var children []entry
		for _, e := range ents {
			crel := filepath.Join(rel, e.Name())
			isDir := e.IsDir()
			if e.Type()&fs.ModeSymlink != 0 {
				if fi, err := os.Stat(filepath.Join(path, e.Name())); err == nil {
					isDir = fi.IsDir()
				}
			}
			en := entry{Name: e.Name(), Dir: isDir}
			if isDir && !gitpkg.AlwaysSkip[e.Name()] && !gitIgnored[crel] {
				if _, err := os.Lstat(filepath.Join(path, e.Name(), ".git")); err == nil {
					g := gitStatus(filepath.Join(path, e.Name()))
					gits[crel] = g
					en.Branch, en.Dirty = g.Branch, g.Dirty
				}
			}
			switch {
			case gitpkg.AlwaysSkip[e.Name()]:
				en.Ignored, en.Reason = true, "excluded"
			case gitIgnored[crel]:
				en.Ignored, en.Reason = true, "gitignored"
			case !isDir && strings.HasSuffix(e.Name(), ".go"):
				fi, err := e.Info()
				if err == nil {
					st := lsppkg.FileStat{Mtime: fi.ModTime(), Size: fi.Size()}
					stats[crel] = st
					g, ok := oldGen[crel]
					if !ok || g.stat != st {
						g = genCache{stat: st, gen: isGenerated(filepath.Join(path, e.Name()))}
					}
					gen[crel] = g
					if g.gen {
						en.Ignored, en.Reason = true, "generated"
					}
				}
			case !isDir && (e.Name() == "go.mod" || e.Name() == "go.work" || e.Name() == "go.sum"):
				if fi, err := e.Info(); err == nil {
					stats[crel] = lsppkg.FileStat{Mtime: fi.ModTime(), Size: fi.Size()}
				}
			}
			if !isDir && !en.Ignored {
				files = append(files, crel)
			}
			children = append(children, en)
		}
		sort.Slice(children, func(i, j int) bool {
			if children[i].Dir != children[j].Dir {
				return children[i].Dir
			}
			return strings.ToLower(children[i].Name) < strings.ToLower(children[j].Name)
		})
		dirs[rel] = children
		return nil
	})
	sort.Strings(files)

	p.Mu.Lock()
	first := len(p.dirs) == 0
	p.dirs, p.files, p.stats, p.gen, p.Git = dirs, files, stats, gen, gits
	p.state = "ready"
	p.version++
	p.Mu.Unlock()
	if first {
		slog.Info("indexed project", "project", p.Cfg.ID, "files", len(files), "took", time.Since(start).Round(time.Millisecond))
	}
	if !first {
		p.notifyChanges(oldStats, stats)
	}
}

// notifyChanges tells gopls about Go files that changed on disk since the last index.
func (p *Project) notifyChanges(old, cur map[string]lsppkg.FileStat) {
	p.lspMu.Lock()
	l := p.lsp
	p.lspMu.Unlock()
	if l == nil {
		return
	}
	var changes []lsppkg.FileEvent
	for rel, st := range cur {
		o, ok := old[rel]
		if !ok {
			changes = append(changes, lsppkg.FileEvent{URI: lsppkg.PathToURI(filepath.Join(p.Cfg.Path, rel)), Type: 1})
		} else if o != st {
			changes = append(changes, lsppkg.FileEvent{URI: lsppkg.PathToURI(filepath.Join(p.Cfg.Path, rel)), Type: 2})
		}
	}
	for rel := range old {
		if _, ok := cur[rel]; !ok {
			changes = append(changes, lsppkg.FileEvent{URI: lsppkg.PathToURI(filepath.Join(p.Cfg.Path, rel)), Type: 3})
		}
	}
	if len(changes) > 0 {
		l.Notify("workspace/didChangeWatchedFiles", map[string]any{"changes": changes})
	}
}

// gitStatus returns the checked-out branch and whether tracked files have changes, with no optional
// locks, so that indexing never holds index.lock against the user's own git commands, and git's
// hooks off (GitNoHooks): a status that refreshes the index runs post-index-change.
func gitStatus(dir string) gitInfo {
	out, err := exec.Command("git", "--no-optional-locks", "-c", gitpkg.GitNoHooks, "-C", dir, "status", "--porcelain=v2", "--branch", "--untracked-files=no").Output()
	if err != nil {
		return gitInfo{Branch: GitBranch(dir)}
	}
	var g gitInfo
	oid := ""
	for _, line := range strings.Split(string(out), "\n") {
		switch {
		case strings.HasPrefix(line, "# branch.head "):
			g.Branch = strings.TrimPrefix(line, "# branch.head ")
		case strings.HasPrefix(line, "# branch.oid "):
			oid = strings.TrimPrefix(line, "# branch.oid ")
		case line != "" && !strings.HasPrefix(line, "#"):
			g.Dirty = true
		}
	}
	if g.Branch == "(detached)" && len(oid) >= 8 {
		g.Branch = oid[:8]
	}
	return g
}

func gitIgnoredPaths(dir string) []string {
	out, err := exec.Command("git", "-c", gitpkg.GitNoHooks, "-C", dir, "ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z").Output()
	if err != nil {
		return nil
	}
	var res []string
	for _, s := range bytes.Split(out, []byte{0}) {
		if len(s) > 0 {
			res = append(res, strings.TrimSuffix(string(s), "/"))
		}
	}
	return res
}

func isGenerated(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 64*1024)
	for i := 0; i < 40 && sc.Scan(); i++ {
		line := sc.Text()
		if generatedRe.MatchString(line) {
			return true
		}
		if strings.HasPrefix(line, "package ") {
			return false
		}
	}
	return false
}

func (p *Project) children(rel string, showIgnored bool) ([]entry, bool) {
	p.Mu.RLock()
	ents, ok := p.dirs[rel]
	p.Mu.RUnlock()
	if !ok {
		// Not indexed (ignored directory or symlink): read from disk.
		des, err := os.ReadDir(filepath.Join(p.Cfg.Path, rel))
		if err != nil {
			return nil, false
		}
		for _, d := range des {
			ents = append(ents, entry{Name: d.Name(), Dir: d.IsDir()})
		}
		sort.Slice(ents, func(i, j int) bool {
			if ents[i].Dir != ents[j].Dir {
				return ents[i].Dir
			}
			return strings.ToLower(ents[i].Name) < strings.ToLower(ents[j].Name)
		})
		return ents, true
	}
	if showIgnored {
		return ents, true
	}
	res := make([]entry, 0, len(ents))
	for _, e := range ents {
		if !e.Ignored {
			res = append(res, e)
		}
	}
	return res, true
}

type findResult struct {
	Rel   string `json:"rel"`
	Score int    `json:"score"`
}

// find does an IntelliJ-ish fuzzy match of query against all indexed file paths.
func (p *Project) find(query string, limit int) []findResult {
	q := strings.ToLower(strings.TrimSpace(query))
	if q == "" {
		return nil
	}
	p.Mu.RLock()
	files := p.files
	p.Mu.RUnlock()
	var res []findResult
	for _, f := range files {
		target := strings.ToLower(f)
		if !strings.Contains(q, "/") {
			target = strings.ToLower(filepath.Base(f))
		}
		if s, ok := fuzzyScore(target, q); ok {
			if !strings.Contains(q, "/") {
				s += 1000
			}
			res = append(res, findResult{Rel: f, Score: s - len(f)})
		}
	}
	if len(res) == 0 && !strings.Contains(q, "/") {
		for _, f := range files {
			if s, ok := fuzzyScore(strings.ToLower(f), q); ok {
				res = append(res, findResult{Rel: f, Score: s - len(f)})
			}
		}
	}
	sort.Slice(res, func(i, j int) bool {
		if res[i].Score != res[j].Score {
			return res[i].Score > res[j].Score
		}
		return res[i].Rel < res[j].Rel
	})
	if len(res) > limit {
		res = res[:limit]
	}
	return res
}

func fuzzyScore(target, q string) (int, bool) {
	score, ti, prev := 0, 0, -2
	for _, qc := range q {
		idx := strings.IndexRune(target[ti:], qc)
		if idx < 0 {
			return 0, false
		}
		pos := ti + idx
		switch {
		case pos == prev+1:
			score += 15
		case pos == 0 || strings.ContainsRune("/_-. ", rune(target[pos-1])):
			score += 10
		default:
			score++
		}
		prev, ti = pos, pos+len(string(qc))
	}
	if strings.HasPrefix(target, q) {
		score += 50
	}
	return score, true
}

func (p *Project) Status() (state string, version, files int) {
	p.Mu.RLock()
	defer p.Mu.RUnlock()
	return p.state, p.version, len(p.files)
}

// gopls returns the running gopls for this project, starting it if needed.
func (p *Project) gopls() (*lsppkg.LSPClient, error) {
	p.lspMu.Lock()
	defer p.lspMu.Unlock()
	if p.lsp != nil && !p.lsp.IsDead() {
		p.lsp.Touch()
		return p.lsp, nil
	}
	var env []string
	if gw := gitpkg.SyntheticGoWork(p.Cfg.ID, p.Cfg.Path); gw != "" {
		env = append(env, "GOWORK="+gw)
		slog.Info("using generated go.work", "project", p.Cfg.ID, "gowork", gw)
	}
	l, err := lsppkg.StartGopls(p.Cfg.Path, env...)
	if err != nil {
		return nil, err
	}
	p.lsp = l
	go p.Srv.limitGopls(p)
	return l, nil
}

func (p *Project) goplsIfRunning() *lsppkg.LSPClient {
	p.lspMu.Lock()
	defer p.lspMu.Unlock()
	if p.lsp != nil && !p.lsp.IsDead() {
		return p.lsp
	}
	return nil
}

func (p *Project) stopGopls() {
	p.lspMu.Lock()
	defer p.lspMu.Unlock()
	if p.lsp != nil {
		slog.Info("stopping gopls", "project", p.Cfg.ID)
		p.lsp.Shutdown()
		p.lsp = nil
	}
}

// branches lists the branches of all repos in the project, the root repo's first.
func (p *Project) branches() []string {
	p.Mu.RLock()
	repos := make([]string, 0, len(p.Git))
	for rel := range p.Git {
		repos = append(repos, rel)
	}
	p.Mu.RUnlock()
	sort.Strings(repos)
	seen := map[string]bool{}
	res := []string{}
	for _, rel := range repos {
		for _, b := range gitpkg.GitBranches(filepath.Join(p.Cfg.Path, rel)) {
			if !seen[b] && len(res) < gitpkg.MaxBranches {
				seen[b] = true
				res = append(res, b)
			}
		}
	}
	return res
}

// Changes collects the changes of every repo in the project against base; "" compares with the base
// a feature names for the repo (server.WorkspaceRepoBases: a review space's PR's fork) or for the
// workspace (server.WorkspaceBase: a PR space's fork from its PR's base), answered under that base's
// label, else with the default bases. Each repo also says how many commits its HEAD has since it
// forked from the default base.
func (p *Project) Changes(base string) *gitpkg.ProjectChanges {
	label := ""
	var named map[string]NamedBase
	if base == "" {
		base, label = p.Srv.WorkspaceBase(p.Cfg.Path)
		named = p.Srv.WorkspaceRepoBases(p.Cfg.Path)
	}
	p.Mu.RLock()
	repos := make([]gitpkg.RepoInfo, 0, len(p.Git))
	for rel, g := range p.Git {
		repos = append(repos, gitpkg.RepoInfo{Path: rel, Dirty: g.Dirty})
	}
	p.Mu.RUnlock()
	sort.Slice(repos, func(i, j int) bool { return repos[i].Path < repos[j].Path }) // the root repo ("") first, so it names the base
	pc := &gitpkg.ProjectChanges{Files: []*gitpkg.FileDiff{}, Repos: repos, Deleted: []gitpkg.DeletedFile{}}
	// the repos are read at once, as many as there are up to changesWorkers; each fills its own slot,
	// merged in order
	found := make([]*repoFound, len(repos))
	sem := make(chan struct{}, max(1, min(len(repos), changesWorkers)))
	var wg sync.WaitGroup
	for i := range repos {
		rbase, rlabel := base, label
		if nb, ok := named[repos[i].Path]; ok {
			rbase, rlabel = nb.Base, nb.Label
		}
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer func() { <-sem; wg.Done() }()
			found[i] = p.keptRepoChanges(&repos[i], rbase, rlabel)
		}()
	}
	wg.Wait()
	for i := range repos {
		f := found[i]
		if f == nil {
			continue
		}
		if pc.Base == "" {
			pc.Base = repos[i].Base
		}
		pc.Files = append(pc.Files, f.files...)
		pc.Deleted = append(pc.Deleted, f.deleted...)
	}
	sort.Slice(pc.Files, func(i, j int) bool { return pc.Files[i].Rel < pc.Files[j].Rel })
	sort.Slice(pc.Deleted, func(i, j int) bool { return pc.Deleted[i].Rel < pc.Deleted[j].Rel })
	return pc
}

// changesWorkers is how many repos Changes reads at once: a review space holds 7 or 8, read in one
// wave (perf-r21 item 5: 6 took two), and each read is a few git processes walking that repo's tree.
const changesWorkers = 8

// repoFound is one repo's part of a change set: its files and its deleted files, with paths in the
// project.
type repoFound struct {
	files   []*gitpkg.FileDiff
	deleted []gitpkg.DeletedFile
}

// repoChanges reads one repo of the project against base, filling in repo's branch, base and
// commits ahead; nil when it has nothing to diff against (no commit yet).
func (p *Project) repoChanges(repo *gitpkg.RepoInfo, base, label string) *repoFound {
	dir := filepath.Join(p.Cfg.Path, repo.Path)
	repo.Branch = GitBranch(dir)
	rc := gitpkg.GitRepoChanges(dir, base)
	if rc == nil {
		return nil
	}
	repo.Base, repo.Commit = rc.Base, rc.Commit
	if label != "" && rc.Base == base {
		repo.Base = label
	}
	fork := rc.Commit
	if base != "" {
		fork, _ = gitpkg.GitBase(dir, "")
	}
	repo.Ahead = gitpkg.CommitsSince(dir, fork)
	f := &repoFound{}
	for frel, d := range rc.Files {
		d.Repo = repo.Path
		d.Rel = filepath.Join(repo.Path, frel)
		d.Path = filepath.Join(p.Cfg.Path, d.Rel)
		f.files = append(f.files, d)
	}
	for _, frel := range rc.Deleted {
		rel := filepath.Join(repo.Path, frel)
		f.deleted = append(f.deleted, gitpkg.DeletedFile{Repo: repo.Path, Rel: rel, Path: filepath.Join(p.Cfg.Path, rel)})
	}
	return f
}

// repoPart is one repo's part of a change set as read at one state of the repo: the repo as the read
// filled it in (branch, base, fork commit, commits ahead) and its files.
type repoPart struct {
	repo  gitpkg.RepoInfo
	found *repoFound
}

// keptRepoChanges is repoChanges kept by what its answer depends on: the repo, the base and label
// asked, and the repo's state (gitpkg.RepoStamp: its refs, HEAD, and the work tree as git status
// lists it). A later call at the same state gets the kept part, or joins the read out for it; a
// state that moved forgets the part read at the old one. A repo git cannot stamp is read each time.
func (p *Project) keptRepoChanges(repo *gitpkg.RepoInfo, base, label string) *repoFound {
	dir := filepath.Join(p.Cfg.Path, repo.Path)
	stamp, err := gitpkg.RepoStamp(context.Background(), dir)
	if err != nil {
		return p.repoChanges(repo, base, label)
	}
	of := repo.Path + "\x00" + base + "\x00" + label + "\x00"
	p.kept.Forget(func(k string) bool { return strings.HasPrefix(k, of) && k != of+stamp })
	asked := *repo
	part, _ := p.kept.Do(of+stamp, func() (repoPart, error) {
		r := asked
		return repoPart{repo: r, found: p.repoChanges(&r, base, label)}, nil
	})
	repo.Branch, repo.Base, repo.Commit, repo.Ahead = part.repo.Branch, part.repo.Base, part.repo.Commit, part.repo.Ahead
	return part.found.copied()
}

// copied is a copy of f whose file entries a caller may change without changing the kept part.
func (f *repoFound) copied() *repoFound {
	if f == nil {
		return nil
	}
	c := &repoFound{files: make([]*gitpkg.FileDiff, len(f.files)), deleted: append([]gitpkg.DeletedFile(nil), f.deleted...)}
	for i, d := range f.files {
		dd := *d
		c.files[i] = &dd
	}
	return c
}

// PrefetchChanges starts SharedChanges's read of base unless one is out, for the rail's hover or
// press (POST /api/changes/prefetch): the switch that follows finds each repo's part kept, or waits
// on the read already out. It returns at once; done, when not nil, is told as the read ends.
func (p *Project) PrefetchChanges(base string, done func()) {
	p.flightMu.Lock()
	busy := p.flights[base] != nil
	p.flightMu.Unlock()
	if busy {
		if done != nil {
			done()
		}
		return
	}
	go func() {
		if done != nil {
			defer done()
		}
		WaitFirstIndex(context.Background(), p, ChangesIndexWait)
		p.SharedChanges(base)
	}()
}

// SharedChanges is Changes for GET /api/changes: identical calls share one read, and no caller gets
// a read that started before it asked. A call while a read of the same base is out waits for the next
// read, which starts as that one ends and which every call in the meantime shares: at most one read
// out and one waiting per base, however many ask. Each repo's part is kept by the repo's state
// (keptRepoChanges), so a read of a repo that has not moved since costs its stamp: two git processes.
func (p *Project) SharedChanges(base string) *gitpkg.ProjectChanges {
	p.flightMu.Lock()
	if p.flights == nil {
		p.flights = map[string]*changesFlight{}
	}
	f := p.flights[base]
	if f == nil {
		f = &changesFlight{}
		p.flights[base] = f
	}
	if f.running == nil {
		c := &changesCall{done: make(chan struct{})}
		f.running = c
		p.flightMu.Unlock()
		p.runChanges(base, f, c)
		return c.pc
	}
	if f.next == nil {
		f.next = &changesCall{done: make(chan struct{})}
	}
	c := f.next
	p.flightMu.Unlock()
	<-c.done
	return c.pc
}

// changesFlight is a base's read out and the one waiting to start after it.
type changesFlight struct{ running, next *changesCall }

// changesCall is one read of the changes, shared by every caller of it: done closes once pc is set.
type changesCall struct {
	done chan struct{}
	pc   *gitpkg.ProjectChanges
}

// runChanges does the read c, then starts the next one if a caller is waiting for it.
func (p *Project) runChanges(base string, f *changesFlight, c *changesCall) {
	defer func() {
		close(c.done)
		p.flightMu.Lock()
		next := f.next
		f.running, f.next = next, nil
		if next == nil {
			delete(p.flights, base)
		}
		p.flightMu.Unlock()
		if next != nil {
			go p.runChanges(base, f, next)
		}
	}()
	c.pc = p.Changes(base)
}
