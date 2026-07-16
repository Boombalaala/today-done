package main

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	maxGitCommits    = 50
	maxDocumentItems = 500
)

type activityReadError struct {
	Root    string `json:"root"`
	Message string `json:"message"`
}

type gitCommitActivity struct {
	Hash       string `json:"hash"`
	ShortHash  string `json:"shortHash"`
	Subject    string `json:"subject"`
	Author     string `json:"author"`
	Committed  string `json:"committedAt"`
	Files      int    `json:"files"`
	Insertions int    `json:"insertions"`
	Deletions  int    `json:"deletions"`
}

type gitRepositoryActivity struct {
	Root               string              `json:"root"`
	Name               string              `json:"name"`
	Branch             string              `json:"branch"`
	Commits            []gitCommitActivity `json:"commits"`
	ChangedFiles       []string            `json:"changedFiles"`
	WorktreeInsertions int                 `json:"worktreeInsertions"`
	WorktreeDeletions  int                 `json:"worktreeDeletions"`
}

type gitTodayResponse struct {
	Date         string                  `json:"date"`
	Repositories []gitRepositoryActivity `json:"repositories"`
	Errors       []activityReadError     `json:"errors"`
}

type documentActivity struct {
	Root       string `json:"root"`
	Path       string `json:"path"`
	Title      string `json:"title"`
	Extension  string `json:"extension"`
	ModifiedAt string `json:"modifiedAt"`
}

type docsTodayResponse struct {
	Date      string              `json:"date"`
	Documents []documentActivity  `json:"documents"`
	Errors    []activityReadError `json:"errors"`
}

var supportedDocumentExtensions = map[string]bool{
	".csv":   true,
	".doc":   true,
	".docx":  true,
	".md":    true,
	".pages": true,
	".pdf":   true,
	".ppt":   true,
	".pptx":  true,
	".rtf":   true,
	".txt":   true,
	".xls":   true,
	".xlsx":  true,
}

var ignoredDocumentDirectories = map[string]bool{
	".git":         true,
	".next":        true,
	"build":        true,
	"dist":         true,
	"node_modules": true,
	"vendor":       true,
}

func (s *server) getGitToday(w http.ResponseWriter, r *http.Request) {
	state, _ := s.loadState()
	if len(state.GitRoots) == 0 {
		writeError(w, http.StatusUnauthorized, "NOT_CONNECTED", "请先授权 Git 仓库")
		return
	}
	start, end, date, err := localTodayWindow()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "TIMEZONE_FAILED", "无法加载本地时区")
		return
	}
	response := gitTodayResponse{
		Date:         date,
		Repositories: []gitRepositoryActivity{},
		Errors:       []activityReadError{},
	}
	for _, root := range state.GitRoots {
		activity, readErr := s.readGitRepository(r.Context(), root, start, end)
		if readErr != nil {
			response.Errors = append(response.Errors, activityReadError{Root: root, Message: "仓库当前不可读取"})
			continue
		}
		response.Repositories = append(response.Repositories, activity)
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *server) getDocsToday(w http.ResponseWriter, r *http.Request) {
	state, _ := s.loadState()
	if len(state.DocRoots) == 0 {
		writeError(w, http.StatusUnauthorized, "NOT_CONNECTED", "请先授权工作文档文件夹")
		return
	}
	start, end, date, err := localTodayWindow()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "TIMEZONE_FAILED", "无法加载本地时区")
		return
	}
	response := docsTodayResponse{
		Date:      date,
		Documents: []documentActivity{},
		Errors:    []activityReadError{},
	}
	for _, root := range state.DocRoots {
		documents, readErr := readDocumentMetadata(root, start, end)
		if readErr != nil {
			response.Errors = append(response.Errors, activityReadError{Root: root, Message: "文档目录当前不可读取"})
			continue
		}
		response.Documents = append(response.Documents, documents...)
	}
	sort.Slice(response.Documents, func(i, j int) bool {
		return response.Documents[i].ModifiedAt > response.Documents[j].ModifiedAt
	})
	if len(response.Documents) > maxDocumentItems {
		response.Documents = response.Documents[:maxDocumentItems]
	}
	writeJSON(w, http.StatusOK, response)
}

func localTodayWindow() (time.Time, time.Time, string, error) {
	location, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		return time.Time{}, time.Time{}, "", err
	}
	now := time.Now().In(location)
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, location)
	return start, now, start.Format("2006-01-02"), nil
}

func (s *server) runLocal(parent context.Context, name string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(parent, 20*time.Second)
	defer cancel()
	return s.processRunner().Run(ctx, name, args...)
}

func (s *server) readGitRepository(ctx context.Context, root string, start, end time.Time) (gitRepositoryActivity, error) {
	branchRaw, err := s.runLocal(ctx, "git", "-C", root, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return gitRepositoryActivity{}, err
	}
	activity := gitRepositoryActivity{
		Root:         root,
		Name:         filepath.Base(root),
		Branch:       strings.TrimSpace(string(branchRaw)),
		Commits:      []gitCommitActivity{},
		ChangedFiles: []string{},
	}

	logRaw, err := s.runLocal(ctx, "git", "-C", root, "log",
		"--since="+start.Format(time.RFC3339),
		"--until="+end.Format(time.RFC3339),
		"--max-count="+strconv.Itoa(maxGitCommits),
		"--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1e")
	if err != nil {
		return gitRepositoryActivity{}, err
	}
	activity.Commits = parseGitCommits(logRaw)
	for index := range activity.Commits {
		statsRaw, statsErr := s.runLocal(ctx, "git", "-C", root, "show", "--numstat", "--format=", activity.Commits[index].Hash, "--")
		if statsErr != nil {
			continue
		}
		activity.Commits[index].Files, activity.Commits[index].Insertions, activity.Commits[index].Deletions = parseNumstat(statsRaw)
	}

	statusRaw, err := s.runLocal(ctx, "git", "-C", root, "status", "--porcelain=v1", "-z", "--untracked-files=all")
	if err != nil {
		return gitRepositoryActivity{}, err
	}
	activity.ChangedFiles = parseGitStatusPaths(statusRaw)
	unstagedRaw, unstagedErr := s.runLocal(ctx, "git", "-C", root, "diff", "--numstat", "--")
	stagedRaw, stagedErr := s.runLocal(ctx, "git", "-C", root, "diff", "--cached", "--numstat", "--")
	if unstagedErr == nil {
		_, additions, deletions := parseNumstat(unstagedRaw)
		activity.WorktreeInsertions += additions
		activity.WorktreeDeletions += deletions
	}
	if stagedErr == nil {
		_, additions, deletions := parseNumstat(stagedRaw)
		activity.WorktreeInsertions += additions
		activity.WorktreeDeletions += deletions
	}
	return activity, nil
}

func parseGitCommits(raw []byte) []gitCommitActivity {
	commits := []gitCommitActivity{}
	for _, record := range strings.Split(string(raw), "\x1e") {
		record = strings.TrimSpace(record)
		if record == "" {
			continue
		}
		fields := strings.Split(record, "\x1f")
		if len(fields) != 5 {
			continue
		}
		commits = append(commits, gitCommitActivity{
			Hash:      fields[0],
			ShortHash: fields[1],
			Author:    fields[2],
			Committed: fields[3],
			Subject:   fields[4],
		})
	}
	return commits
}

func parseGitStatusPaths(raw []byte) []string {
	records := strings.Split(string(raw), "\x00")
	paths := []string{}
	seen := map[string]bool{}
	for index := 0; index < len(records); index++ {
		record := records[index]
		if len(record) < 4 {
			continue
		}
		status := record[:2]
		path := record[3:]
		if path != "" && !seen[path] {
			seen[path] = true
			paths = append(paths, path)
		}
		if (strings.ContainsAny(status, "RC")) && index+1 < len(records) {
			index++
		}
	}
	sort.Strings(paths)
	return paths
}

func parseNumstat(raw []byte) (files, insertions, deletions int) {
	seen := map[string]bool{}
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		fields := strings.SplitN(line, "\t", 3)
		if len(fields) != 3 {
			continue
		}
		if !seen[fields[2]] {
			seen[fields[2]] = true
			files++
		}
		if value, err := strconv.Atoi(fields[0]); err == nil {
			insertions += value
		}
		if value, err := strconv.Atoi(fields[1]); err == nil {
			deletions += value
		}
	}
	return files, insertions, deletions
}

func readDocumentMetadata(root string, start, end time.Time) ([]documentActivity, error) {
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return nil, errors.New("document root is unavailable")
	}
	documents := []documentActivity{}
	err = filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if path == root {
				return walkErr
			}
			return nil
		}
		if entry.IsDir() {
			if path != root && (ignoredDocumentDirectories[entry.Name()] || strings.HasPrefix(entry.Name(), ".")) {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.HasPrefix(entry.Name(), ".") {
			return nil
		}
		extension := strings.ToLower(filepath.Ext(entry.Name()))
		if !supportedDocumentExtensions[extension] {
			return nil
		}
		fileInfo, infoErr := entry.Info()
		if infoErr != nil || fileInfo.ModTime().Before(start) || fileInfo.ModTime().After(end) {
			return nil
		}
		relativePath, relativeErr := filepath.Rel(root, path)
		if relativeErr != nil {
			return nil
		}
		documents = append(documents, documentActivity{
			Root:       root,
			Path:       relativePath,
			Title:      strings.TrimSuffix(entry.Name(), filepath.Ext(entry.Name())),
			Extension:  extension,
			ModifiedAt: fileInfo.ModTime().Format(time.RFC3339),
		})
		if len(documents) >= maxDocumentItems {
			return fs.SkipAll
		}
		return nil
	})
	return documents, err
}
