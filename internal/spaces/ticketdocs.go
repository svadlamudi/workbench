//go:build darwin || linux

package spaces

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/textx"
)

// A ticket's docs live in its space, beside its worktrees: its plans, QA reports, hand-off and review
// rounds' feedback and approval files in its docs folder, <spaces_dir>/<KEY>/<space_docs_folder>, its
// QA captures in the folder's qa, where the ticket's session saves them, the annotated copies and
// stills of the review's comments on them in the folder's attachments (attachments.go), and its
// walkthroughs in the folder's walkthroughs (tourstore.go), so that `ticket clean` removes them with
// the space. A ticket without a space, or one started before its docs moved there, keeps them in
// docs_dir and its captures in artifact_dirs, /tmp unless set. A no-ticket item's brief stays in
// docs_dir (local.go), as it outlives the space. Workbench reads both, the space's first: a doc of the
// same name in both shows once, as the space has it, and a capture of the space hides one of the same
// name in artifact_dirs. A new doc goes to the space while the ticket has one (NewDocsDir), and the
// review rounds are numbered across both folders, so that a ticket in review as its docs move goes on
// from its last round. `workbench captures` (capturescmd.go) moves the captures of before into the
// spaces.

var ErrNotOwnFolder = errors.New("a link or a file, not a folder of the space's own")

// OwnDir reports whether path is a folder itself, rather than a link to one.
func OwnDir(path string) bool {
	fi, err := os.Lstat(path)
	return err == nil && fi.IsDir()
}

// OwnOrMissing reports whether path is a folder of its own, or nothing yet.
func OwnOrMissing(path string) bool {
	fi, err := os.Lstat(path)
	return errors.Is(err, fs.ErrNotExist) || err == nil && fi.IsDir()
}

// TicketSpace is the space of ticket key, <spaces_dir>/<KEY>, while it is a folder of its own rather
// than a link, as `ticket clean` takes it, and no git work tree itself, whose docs folder would be the
// repo's own; "" otherwise, and for a key that is no ticket's (ArtifactKey), as the ask and task
// spaces of spaces_dir are, which hold no ticket docs.
func TicketSpace(cfg *configpkg.Config, key string) string {
	if !ArtifactKey(key) {
		return ""
	}
	space := filepath.Join(cfg.EffectiveSpacesDir(), key)
	if _, err := os.Lstat(filepath.Join(space, ".git")); !OwnDir(space) || !errors.Is(err, fs.ErrNotExist) {
		return ""
	}
	return space
}

// SpaceDocsDir is the folder of key's docs in its space, <space>/<docs folder>, while it is a folder
// of the space's own, which `ticket clean` removes; "" when the ticket has no space, the folder is not
// made yet, or it is a link.
func SpaceDocsDir(cfg *configpkg.Config, key string) string {
	space := TicketSpace(cfg, key)
	if space == "" {
		return ""
	}
	if dir := filepath.Join(space, cfg.EffectiveSpaceDocsFolder()); OwnDir(dir) {
		return dir
	}
	return ""
}

// SpaceCapturesDir is the folder of key's QA captures in its space, <space>/<docs folder>/qa, while
// the ticket has a space, whether or not the folder is made yet; "" for a ticket without a space.
// refused names the one of the docs folder and qa that is a link or a file, which leaves the captures
// unread; "" while both are the space's own folders, or not made yet.
func SpaceCapturesDir(cfg *configpkg.Config, key string) (dir, refused string) {
	space := TicketSpace(cfg, key)
	if space == "" {
		return "", ""
	}
	docs := filepath.Join(space, cfg.EffectiveSpaceDocsFolder())
	dir = filepath.Join(docs, configpkg.SpaceCapturesFolder)
	for _, d := range []string{docs, dir} {
		if !OwnOrMissing(d) {
			return dir, d
		}
	}
	return dir, ""
}

// SpaceAttachmentsDir is the folder of the attachments of key's review in its space, <space>/<docs
// folder>/attachments: the annotated copies and stills of the comments on its captures, while the
// ticket has a space and neither the docs folder nor attachments is a link or a file, whether or not
// they are made yet; "" otherwise, the attachments then going to docs_dir's (attachmentsHomeOf).
func SpaceAttachmentsDir(cfg *configpkg.Config, key string) string {
	space := TicketSpace(cfg, key)
	if space == "" {
		return ""
	}
	docs := filepath.Join(space, cfg.EffectiveSpaceDocsFolder())
	dir := filepath.Join(docs, AttachmentsFolder)
	if !OwnOrMissing(docs) || !OwnOrMissing(dir) {
		return ""
	}
	return dir
}

// CaptureDirs are the folders key's captures are looked for in, in order: its space's <docs
// folder>/qa, space (SpaceCapturesDir), unless that is refused, then artifact_dirs.
func CaptureDirs(cfg *configpkg.Config, key string) (dirs []string, space, refused string) {
	dirs = cfg.EffectiveArtifactDirs()
	if space, refused = SpaceCapturesDir(cfg, key); space == "" || refused != "" {
		return dirs, "", refused
	}
	return append([]string{space}, slices.DeleteFunc(dirs, func(d string) bool { return d == space })...), space, ""
}

// TicketDocDirs are the folders key's docs are read from, in order: its space's (SpaceDocsDir) when it
// is there, then docs_dir.
func TicketDocDirs(cfg *configpkg.Config, key string) []string {
	docsDir := cfg.EffectiveDocsDir()
	if dir := SpaceDocsDir(cfg, key); dir != "" && dir != filepath.Clean(docsDir) {
		return []string{dir, docsDir}
	}
	return []string{docsDir}
}

// docEntry is a regular file of a ticket's docs folders.
type docEntry struct {
	dir string
	fs.DirEntry
}

func (e docEntry) Path() string { return filepath.Join(e.dir, e.Name()) }

// DocEntries are the regular files of dirs, each name once, the first folder's: a doc of the space
// hides docs_dir's of the same name. A folder missing has none.
func DocEntries(dirs []string) []docEntry {
	var out []docEntry
	seen := map[string]bool{}
	for _, dir := range dirs {
		ents, _ := os.ReadDir(dir)
		for _, e := range ents {
			if e.Type().IsRegular() && !seen[e.Name()] {
				seen[e.Name()] = true
				out = append(out, docEntry{dir, e})
			}
		}
	}
	return out
}

// FindTicketDoc is the path of key's doc named name in the first of its docs folders holding it as a
// regular file (TicketDocDirs); "" when none does.
func FindTicketDoc(cfg *configpkg.Config, key, name string) string {
	for _, e := range DocEntries(TicketDocDirs(cfg, key)) {
		if e.Name() == name {
			return e.Path()
		}
	}
	return ""
}

// NewDocsDir is the folder a new doc of key goes in: its space's docs folder while the ticket has a
// space (ticketSpace), made when the space has none yet, but never the space itself; else docs_dir
// (MakeDocsDir). A docs folder of the space that is a link or a file leaves the doc to docs_dir, as
// for a ticket without a space.
func NewDocsDir(cfg *configpkg.Config, key string) (string, error) {
	if space := TicketSpace(cfg, key); space != "" {
		dir := filepath.Join(space, cfg.EffectiveSpaceDocsFolder())
		if err := os.Mkdir(dir, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
			return "", err
		}
		if OwnDir(dir) {
			return dir, nil
		}
	}
	return MakeDocsDir(cfg)
}

// MakeDocsDir is docs_dir, made unless it is there, as the first doc, brief or image kept there makes
// it: the built-in one, in Workbench's data folder, with its parents; one the settings name only in a
// folder that is there, so that a checkout that holds it and is gone (a clone removed) is never made
// again as a stub of a folder.
func MakeDocsDir(cfg *configpkg.Config) (string, error) {
	dir := cfg.EffectiveDocsDir()
	mkdir := os.Mkdir
	if cfg.DocsDir == "" && cfg.Defaults().DocsPath == "" {
		mkdir = os.MkdirAll
	}
	if err := mkdir(dir, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
		return "", fmt.Errorf("cannot make docs_dir %s: %w", dir, err)
	}
	if !fsx.IsDir(dir) {
		return "", fmt.Errorf("cannot make docs_dir %s: something else is there", dir)
	}
	return dir, nil
}

// IsSpaceDocs reports whether folder, its symlinks resolved, is the docs folder of a ticket's space,
// whose Markdown files every workspace opens and edits as it does docs_dir's (sharedDoc): the folder
// that SpaceDocsDir names for the ticket of folder's parent, dir being folder as os.Stat found it.
func IsSpaceDocs(cfg *configpkg.Config, folder string, dir fs.FileInfo) bool {
	docs := SpaceDocsDir(cfg, filepath.Base(filepath.Dir(folder)))
	if docs == "" {
		return false
	}
	fi, err := os.Stat(docs)
	return err == nil && os.SameFile(dir, fi)
}

// ArtifactKey reports whether key names captures: a Jira key or a no-ticket key. TicketKeyRe takes
// more, _ among it, which ends the key in a capture's name.
func ArtifactKey(key string) bool { return keys.JiraKeyRe.MatchString(key) || keys.IsNoTicketKey(key) }

func BriefName(key string) string { return key + keys.BriefSuffix }

// AttachmentsFolder holds the images kept, in docs_dir and in a ticket space's docs folder.
const AttachmentsFolder = "attachments"

// ApprovalRound is the round of an approval file of stem, <stem>-approval-<N>.md, its N read as
// FeedbackRound reads a feedback file's; 0 for any other name.
func ApprovalRound(name, stem string) int {
	if n, ok := strings.CutPrefix(name, stem+ApprovalInfix); ok {
		return FeedbackRound(stem+FeedbackInfix+n, stem)
	}
	return 0
}

// AskspaceKindOf is the kind of space a folder name may hold: pr for pr-<repo>-<n>, main for main,
// review for review-<key>, "" for any other name.
func AskspaceKindOf(name string) string {
	switch {
	case name == AskspaceMainName:
		return AskspaceKindMain
	case AskspacePRNameRe.MatchString(name):
		return AskspaceKindPR
	case AskspaceRevNameRe.MatchString(name):
		return AskspaceKindReview
	}
	return ""
}

// AskspacePR reports whether root is a PR space or a review space of spaces (AskspaceRoot), whose
// code is the PRs' authors': a walkthrough's claude runs no git there (walkthrough.go).
func AskspacePR(spaces, root string) bool {
	m, ok := AskspaceRoot(spaces, root)
	return ok && (m.Kind == AskspaceKindPR || m.Kind == AskspaceKindReview)
}

// AskspaceReadMark reads the marker at a space's root, else the one of a space made before the rename:
// fs.ErrNotExist when the folder has neither, an error for one that is no plain file or holds no mark.
func AskspaceReadMark(root string) (AskspaceMark, error) {
	path := filepath.Join(root, AskspaceMarker)
	fi, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		path = filepath.Join(root, LegacyNameAskspaceMarker)
		fi, err = os.Lstat(path)
	}
	if err != nil {
		return AskspaceMark{}, err
	}
	if !fi.Mode().IsRegular() {
		return AskspaceMark{}, fmt.Errorf("%s is no plain file", path)
	}
	f, err := os.Open(path)
	if err != nil {
		return AskspaceMark{}, err
	}
	defer f.Close()
	var m AskspaceMark
	if err := json.NewDecoder(io.LimitReader(f, maxAskspaceMarker)).Decode(&m); err != nil {
		return AskspaceMark{}, fmt.Errorf("%s: %w", path, err)
	}
	if m.Trees == nil {
		m.Trees = []AskspaceTree{}
	}
	return m, nil
}

// AskspaceRoot reports whether root is an ask space of spaces (spaces_dir): a real folder directly
// in it, named pr-<repo>-<n>, review-<key> or main, holding a marker of that kind as a plain file. Only such a
// folder is refreshed or removed.
func AskspaceRoot(spaces, root string) (AskspaceMark, bool) {
	if root == "" || spaces == "" || filepath.Dir(root) != filepath.Clean(spaces) {
		return AskspaceMark{}, false
	}
	kind := AskspaceKindOf(filepath.Base(root))
	if dir, err := os.Lstat(root); kind == "" || err != nil || !dir.IsDir() {
		return AskspaceMark{}, false
	}
	m, err := AskspaceReadMark(root)
	return m, err == nil && m.Kind == kind
}

// AskspaceSlug is a repo's name in a folder name: lower-case ASCII letters and digits in kebab case,
// at most maxAskspaceSlug characters; "" for a name without any. web/askspaceutil.js spells it alike.
func AskspaceSlug(name string) string {
	s := strings.Trim(textx.NonSlug.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if len(s) > maxAskspaceSlug {
		s = strings.TrimRight(s[:maxAskspaceSlug], "-")
	}
	return s
}

// AskspaceTargetOf reads a pull request's web address, https://HOST/OWNER/REPO/pull/N, as the ticket
// routes take one, its number from 1 to MaxAskspacePR and its repo's name holding a letter or a
// digit; url is the address rebuilt from those parts.
func AskspaceTargetOf(raw string) (AskspaceTarget, error) {
	raw = strings.TrimSpace(raw)
	if !keys.ValidPRURL(raw) {
		return AskspaceTarget{}, fmt.Errorf("not a pull request link: %q, want https://github.com/OWNER/REPO/pull/N", raw)
	}
	host, owner, repo, number := keys.PRParts(raw)
	switch {
	case number < 1 || number > MaxAskspacePR:
		return AskspaceTarget{}, fmt.Errorf("bad pull request number in %q", raw)
	case !keys.GHName(owner) || !keys.GHName(repo) || AskspaceSlug(repo) == "":
		return AskspaceTarget{}, fmt.Errorf("bad repo in %q", raw)
	}
	t := AskspaceTarget{Host: host, owner: owner, Repo: repo, Number: number}
	t.URL = "https://" + host + "/" + owner + "/" + repo + "/pull/" + strconv.Itoa(number)
	return t, nil
}

// AttachmentOf checks that path, which a client names, is an image kept in docs_dir's attachments
// folder, or in that of ticket key's space (AttachmentsHome.of), never another ticket's.
func AttachmentOf(cfg *configpkg.Config, key, path string) (Attachment, error) {
	if !filepath.IsAbs(path) {
		return Attachment{}, ErrNotKept
	}
	path = filepath.Clean(path)
	homes := []AttachmentsHome{{Dir: AttachmentsDir(cfg)}}
	if dir := SpaceAttachmentsDir(cfg, key); dir != "" {
		homes = append(homes, AttachmentsHome{Dir: dir, Key: key})
	}
	for _, h := range homes {
		if a, err := h.of(path); err == nil {
			return a, nil
		}
	}
	return Attachment{}, ErrNotKept
}

// AttachmentsDir is docs_dir's folder the images are kept in.
func AttachmentsDir(cfg *configpkg.Config) string {
	return filepath.Join(cfg.EffectiveDocsDir(), AttachmentsFolder)
}

// FeedbackRound is the round of a review feedback file of key, <key>-feedback-<N>.md; 0 for any
// other name.
func FeedbackRound(name, key string) int {
	n, ok := strings.CutPrefix(strings.TrimSuffix(name, ".md"), key+FeedbackInfix)
	if !ok || n == "" || len(n) > 6 || strings.Trim(n, "0123456789") != "" || n[0] == '0' {
		return 0
	}
	round, _ := strconv.Atoi(n)
	return round
}

// ReadTicketDoc reads up to MaxTicketDoc bytes of a file, cut at a character boundary.
func ReadTicketDoc(path string) (TicketDoc, error) {
	f, err := os.Open(path)
	if err != nil {
		return TicketDoc{}, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return TicketDoc{}, errors.New("not a regular file")
	}
	data, err := io.ReadAll(io.LimitReader(f, MaxTicketDoc+1))
	if err != nil {
		return TicketDoc{}, err
	}
	doc := TicketDoc{Name: filepath.Base(path), Path: path, Modified: fi.ModTime().UTC().Format(time.RFC3339Nano), Mtime: fi.ModTime()}
	if len(data) > MaxTicketDoc {
		cut := MaxTicketDoc
		for cut > 0 && !utf8.RuneStart(data[cut]) {
			cut--
		}
		data, doc.Truncated = data[:cut], true
	}
	doc.Markdown = strings.ToValidUTF8(string(data), "�")
	return doc, nil
}

// TaskspaceJoin joins names as a sentence lists them: "a", "a and b", "a, b and c".
func TaskspaceJoin(names []string) string {
	if len(names) < 2 {
		return strings.Join(names, "")
	}
	return strings.Join(names[:len(names)-1], ", ") + " and " + names[len(names)-1]
}

// AskspaceMark is what an ask space's marker says of it, and what GET /api/askspaces lists.
type AskspaceMark struct {
	Kind       string                       `json:"kind"`
	URL        string                       `json:"url,omitempty"`    // a PR space's pull request
	Repo       string                       `json:"repo,omitempty"`   // its repo as gh names it: OWNER/REPO, HOST/OWNER/REPO off github.com
	Number     int                          `json:"number,omitempty"` // its number
	Title      string                       `json:"title,omitempty"`
	State      string                       `json:"state,omitempty"` // OPEN, CLOSED or MERGED, as gh read it last
	Base       string                       `json:"base,omitempty"`  // its base branch as origin's ref, origin/<base branch>, which names its fork
	Fork       string                       `json:"fork,omitempty"`  // the commit its changes are compared with: where its head left the base, found as it was opened last
	Key        string                       `json:"key,omitempty"`   // a review space's ticket
	PRs        []configpkg.AskspaceReviewPR `json:"prs,omitempty"`   // a review space's pull requests, each with its worktree
	Trees      []AskspaceTree               `json:"trees"`
	Created    string                       `json:"created"`
	Refreshed  string                       `json:"refreshed,omitempty"`
	Reviewer   string                       `json:"reviewer,omitempty"`   // a review space's: the session its reviewer agent ran in last
	ReviewerAt string                       `json:"reviewerAt,omitempty"` // when that run started
	Guidance   string                       `json:"guidance,omitempty"`   // a review space's: what the person who asked for the review told its reviewer
}

// Tree is the worktree of the clone named name in m, nil for none.
func (m *AskspaceMark) Tree(name string) *AskspaceTree {
	for i := range m.Trees {
		if m.Trees[i].Name == name {
			return &m.Trees[i]
		}
	}
	return nil
}

// SetTree records where a worktree was put: its entry replaced, or added in the clones' order.
func (m *AskspaceMark) SetTree(t AskspaceTree) {
	if cur := m.Tree(t.Name); cur != nil {
		*cur = t
		return
	}
	m.Trees = append(m.Trees, t)
	slices.SortFunc(m.Trees, func(x, y AskspaceTree) int { return strings.Compare(x.Name, y.Name) })
}

// PrsOf are the numbers of the pull requests whose head the worktree in the folder dir of m was
// fetched for: a PR space's PR, a review space's PR of that folder, none for the main space.
func (m *AskspaceMark) PrsOf(dir string) []int {
	switch m.Kind {
	case AskspaceKindPR:
		if m.Number > 0 {
			return []int{m.Number}
		}
	case AskspaceKindReview:
		for _, pr := range m.PRs {
			if pr.Dir == dir && pr.Number > 0 {
				return []int{pr.Number}
			}
		}
	}
	return nil
}

// PutTree records where a review space's worktree was put: its entry by folder replaced, or added in
// the folders' order, as two pull requests of one repo have worktrees of one clone.
func (m *AskspaceMark) PutTree(t AskspaceTree) {
	if cur := m.TreeAt(t.Dir); cur != nil {
		*cur = t
		return
	}
	m.Trees = append(m.Trees, t)
	slices.SortFunc(m.Trees, func(x, y AskspaceTree) int { return strings.Compare(x.Dir, y.Dir) })
}

// TreeAt is the worktree of m in the folder dir, nil for none.
func (m *AskspaceMark) TreeAt(dir string) *AskspaceTree {
	for i := range m.Trees {
		if m.Trees[i].Dir == dir {
			return &m.Trees[i]
		}
	}
	return nil
}

// AskspaceTarget is the pull request a PR space is for, as its web address names it.
type AskspaceTarget struct {
	URL, Host, owner, Repo string `json:"-"`
	Number                 int    `json:"-"`
}

// Name is the PR space's folder name, pr-<repo>-<n>.
func (t AskspaceTarget) Name() string {
	return askspacePRPrefix + AskspaceSlug(t.Repo) + "-" + strconv.Itoa(t.Number)
}

// Ref names the pull request as the page does: repo#n.
func (t AskspaceTarget) Ref() string { return t.Repo + "#" + strconv.Itoa(t.Number) }

// Slug is the PR's repo as RepoSlug spells a remote: OWNER/REPO, HOST/OWNER/REPO off github.com.
func (t AskspaceTarget) Slug() string {
	if t.Host == "github.com" {
		return t.owner + "/" + t.Repo
	}
	return t.Host + "/" + t.owner + "/" + t.Repo
}

// Dir is the worktree folder of the pull request in a review space: <repo>-<n>.
func (t AskspaceTarget) Dir() string { return AskspaceSlug(t.Repo) + "-" + strconv.Itoa(t.Number) }

// AskspaceTree is a worktree of a space.
type AskspaceTree struct {
	Name   string `json:"name"`   // the clone's folder name under <clones_dir>
	Dir    string `json:"dir"`    // the worktree's folder in the space, the clone's name in kebab case
	Branch string `json:"branch"` // the branch of origin it is compared with: the PR's base, the main space's default branch
	Head   string `json:"head"`   // the commit Workbench put it at last
}

// Attachment is a kept image as POST /api/attachments answers it: its absolute path, for agents and
// terminals; the URL showing it; its name, type and size; and its width and height in pixels where
// the stdlib reads them (not WebP's).
type Attachment struct {
	Path   string `json:"path"`
	URL    string `json:"url"`
	Name   string `json:"name"`
	Type   string `json:"type"`
	Size   int64  `json:"size"`
	Width  int    `json:"width,omitempty"`
	Height int    `json:"height,omitempty"`
}

// AttachmentsHome is a folder images are kept in: docs_dir's, key "", or that of ticket key's space.
type AttachmentsHome struct {
	Dir string `json:"-"`
	Key string `json:"-"`
}

// URL is where the routes serve the image the home's day folder keeps as name: GET
// /api/attachments/<day>/<name> for docs_dir's, GET /api/attachments/<KEY>/<day>/<name> for a space's.
func (h AttachmentsHome) URL(day, name string) string {
	if h.Key == "" {
		return AttachURLPrefix + day + "/" + name
	}
	return AttachURLPrefix + h.Key + "/" + day + "/" + name
}

// File finds the image the home's day folder keeps as name: a regular file in the home once symlinks
// are resolved, there as day/name too. It returns the resolved path; an error says why there is none.
func (h AttachmentsHome) File(day, name string) (string, fs.FileInfo, error) {
	if !AttachDayRe.MatchString(day) || !AttachNameRe.MatchString(name) {
		return "", nil, ErrNotKept
	}
	root, err := filepath.EvalSymlinks(h.Dir)
	if err != nil {
		return "", nil, ErrNotKept
	}
	want := filepath.Join(root, day, name)
	if path, err := filepath.EvalSymlinks(want); err != nil || path != want {
		return "", nil, ErrNotKept
	}
	fi, err := os.Stat(want)
	if err != nil || !fi.Mode().IsRegular() {
		return "", nil, ErrNotKept
	}
	return want, fi, nil
}

// of checks that path, absolute and clean, is an image the home keeps: the home's folder (as it is
// named, or with its symlinks resolved) then a day's folder and a name as the routes take them, a
// regular file there once symlinks are resolved. It answers the image with its path as the home names
// it, its URL, the type of its name and its size.
func (h AttachmentsHome) of(path string) (Attachment, error) {
	rel, ok := strings.CutPrefix(path, h.Dir+string(filepath.Separator))
	if !ok {
		if real, err := filepath.EvalSymlinks(h.Dir); err == nil {
			rel, ok = strings.CutPrefix(path, real+string(filepath.Separator))
		}
	}
	day, name, two := strings.Cut(rel, string(filepath.Separator))
	if !ok || !two {
		return Attachment{}, ErrNotKept
	}
	_, fi, err := h.File(day, name)
	if err != nil {
		return Attachment{}, err
	}
	return Attachment{Path: filepath.Join(h.Dir, day, name), URL: h.URL(day, name), Name: name, Type: RawTypes[filepath.Ext(name)], Size: fi.Size()}, nil
}

// TicketDoc is a Markdown file of a ticket's docs folders (TicketDocDirs).
type TicketDoc struct {
	Name      string `json:"name"`
	Path      string `json:"path"` // in its space's docs folder, or in docs_dir
	Markdown  string `json:"markdown"`
	Modified  string `json:"modified"`
	Truncated bool   `json:"truncated,omitempty"` // only the first MaxTicketDoc bytes are in markdown
	Round     int    `json:"round,omitempty"`     // a review feedback or approval file's round

	Mtime time.Time `json:"-"`
}

const ApprovalInfix = "-approval-"

const AskspaceKindMain = "main"

const AskspaceKindPR = "pr"

const AskspaceKindReview = "review"

const AskspaceMainName = "main" // the main space's folder

const AskspaceMarker = ".workbench-askspace.json" // at a space's root: what the space is, which makes the folder one

// AskspacePRNameRe is a PR space's folder name: pr-<repo>-<n>, its repo's name in kebab case.
var AskspacePRNameRe = regexp.MustCompile(`^pr-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9]{1,9}$`)

const askspacePRPrefix = "pr-" // a PR space's folder, pr-<repo>-<n>

// AskspaceRevNameRe is a review space's folder name: review-<key>, its ticket's key in lower case.
var AskspaceRevNameRe = regexp.MustCompile(`^review-[a-z0-9]+(?:-[a-z0-9]+)*$`)

// AttachDayRe is a day's folder, and AttachNameRe a kept image's name, as the routes take them.
var AttachDayRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

var AttachNameRe = regexp.MustCompile(fmt.Sprintf(`^[0-9a-f]{%d}\.(png|jpe?g|gif|webp)$`, httpx.AttachHashLen))

const AttachURLPrefix = "/api/attachments/"

var ErrNotKept = errors.New("not an image kept in the attachments folder")

const FeedbackInfix = "-feedback-"

const LegacyNameAskspaceMarker = ".codebrowse-askspace.json"

const maxAskspaceMarker = 64 << 10 // bytes of a marker read

const MaxAskspacePR = 999999999

const maxAskspaceSlug = 60 // characters of a repo's name in a folder name

const MaxTicketDoc = 256 << 10 // the most of a plan or hand-off returned

// RawTypes are the file types /api/raw serves, so Markdown previews can show images. Anything
// else (HTML in particular) is refused, since it would run in Workbench's origin.
var RawTypes = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".avif": "image/avif",
	".bmp":  "image/bmp",
	".ico":  "image/x-icon",
	".svg":  "image/svg+xml",
}
