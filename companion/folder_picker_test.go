package main

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
)

type recordingProcessRunner struct {
	command string
	args    []string
	output  string
	err     error
}

func (r *recordingProcessRunner) Run(_ context.Context, command string, args ...string) ([]byte, error) {
	r.command = command
	r.args = append([]string{}, args...)
	return []byte(r.output), r.err
}

func testFolderPicker(goos string, runner processRunner, available ...string) nativeFolderPicker {
	return nativeFolderPicker{
		goos:   goos,
		runner: runner,
		lookupPath: func(name string) (string, error) {
			if slices.Contains(available, name) {
				return "/tools/" + name, nil
			}
			return "", errors.New("not found")
		},
	}
}

func TestNativeFolderPickerCommands(t *testing.T) {
	tests := []struct {
		name        string
		goos        string
		available   []string
		wantCommand string
		wantArgs    []string
	}{
		{
			name:        "macOS uses osascript",
			goos:        "darwin",
			available:   []string{"osascript"},
			wantCommand: "/tools/osascript",
			wantArgs:    []string{"choose folder", "选择工作目录"},
		},
		{
			name:        "Windows uses PowerShell",
			goos:        "windows",
			available:   []string{"powershell.exe"},
			wantCommand: "/tools/powershell.exe",
			wantArgs:    []string{"-STA", "FolderBrowserDialog", "团队''s 工作目录"},
		},
		{
			name:        "Linux uses zenity",
			goos:        "linux",
			available:   []string{"zenity"},
			wantCommand: "/tools/zenity",
			wantArgs:    []string{"--file-selection", "--directory", "选择工作目录"},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			runner := &recordingProcessRunner{output: "/tmp/work\n"}
			picker := testFolderPicker(test.goos, runner, test.available...)
			prompt := "选择工作目录"
			if test.goos == "windows" {
				prompt = "团队's 工作目录"
			}
			path, err := picker.Pick(context.Background(), prompt)
			if err != nil {
				t.Fatal(err)
			}
			if path != "/tmp/work" || runner.command != test.wantCommand {
				t.Fatalf("unexpected result: path=%q command=%q", path, runner.command)
			}
			joinedArgs := strings.Join(runner.args, " ")
			for _, want := range test.wantArgs {
				if !strings.Contains(joinedArgs, want) {
					t.Fatalf("expected args to contain %q, got %q", want, joinedArgs)
				}
			}
		})
	}
}

func TestNativeFolderPickerReportsUnavailableAndCancelled(t *testing.T) {
	unavailable := testFolderPicker("plan9", &recordingProcessRunner{})
	if _, err := unavailable.Pick(context.Background(), "选择目录"); !errors.Is(err, errFolderPickerUnavailable) {
		t.Fatalf("expected unavailable error, got %v", err)
	}

	missing := testFolderPicker("linux", &recordingProcessRunner{})
	if _, err := missing.Pick(context.Background(), "选择目录"); !errors.Is(err, errFolderPickerUnavailable) {
		t.Fatalf("expected missing command to be unavailable, got %v", err)
	}

	cancelled := testFolderPicker("linux", &recordingProcessRunner{err: errors.New("exit status 1")}, "zenity")
	if _, err := cancelled.Pick(context.Background(), "选择目录"); !errors.Is(err, errFolderPickerCancelled) {
		t.Fatalf("expected cancelled error, got %v", err)
	}
}
