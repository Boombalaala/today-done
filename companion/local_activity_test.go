package main

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"
)

func TestParseGitCommits(t *testing.T) {
	raw := []byte("full1\x1fabc123\x1f丽丽\x1f2026-07-16T10:30:00+08:00\x1fAdd local evidence\x1e\nfull2\x1fdef456\x1f丽丽\x1f2026-07-16T09:00:00+08:00\x1fFix summary\x1e")
	commits := parseGitCommits(raw)
	if len(commits) != 2 || commits[0].Subject != "Add local evidence" || commits[1].ShortHash != "def456" {
		t.Fatalf("unexpected commits: %#v", commits)
	}
}

func TestParseGitStatusPathsHandlesRenameRecords(t *testing.T) {
	raw := []byte(" M app/page.tsx\x00R  docs/new.md\x00docs/old.md\x00?? notes/today.txt\x00")
	paths := parseGitStatusPaths(raw)
	want := []string{"app/page.tsx", "docs/new.md", "notes/today.txt"}
	if !reflect.DeepEqual(paths, want) {
		t.Fatalf("unexpected paths: got %#v want %#v", paths, want)
	}
}

func TestParseNumstatSkipsBinaryCounts(t *testing.T) {
	files, insertions, deletions := parseNumstat([]byte("12\t3\tapp/page.tsx\n-\t-\tpublic/demo.png\n"))
	if files != 2 || insertions != 12 || deletions != 3 {
		t.Fatalf("unexpected numstat: files=%d +%d -%d", files, insertions, deletions)
	}
}

func TestReadDocumentMetadataOnlyReturnsTodaysSupportedFiles(t *testing.T) {
	root := t.TempDir()
	now := time.Now()
	files := map[string]string{
		"日报.md":                     "today",
		"nested/方案.docx":            "today",
		"nested/source.go":          "ignored extension",
		".hidden/secret.md":         "ignored directory",
		"node_modules/readme.md":    "ignored directory",
		"nested/.temporary-note.md": "ignored file",
		"old.txt":                   "old",
	}
	for relative, content := range files {
		path := filepath.Join(root, relative)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	old := now.Add(-48 * time.Hour)
	if err := os.Chtimes(filepath.Join(root, "old.txt"), old, old); err != nil {
		t.Fatal(err)
	}

	documents, err := readDocumentMetadata(root, now.Add(-time.Hour), now.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if len(documents) != 2 {
		t.Fatalf("expected two visible document activities, got %#v", documents)
	}
	paths := []string{documents[0].Path, documents[1].Path}
	slices.Sort(paths)
	want := []string{"nested/方案.docx", "日报.md"}
	if !reflect.DeepEqual(paths, want) {
		t.Fatalf("unexpected document paths: got %#v want %#v", paths, want)
	}
}
