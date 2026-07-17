package main

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"runtime"
	"strings"
)

var (
	errFolderPickerUnavailable = errors.New("folder picker unavailable")
	errFolderPickerCancelled   = errors.New("folder picker cancelled")
)

type folderPicker interface {
	Pick(ctx context.Context, prompt string) (string, error)
}

type nativeFolderPicker struct {
	goos       string
	runner     processRunner
	lookupPath func(string) (string, error)
}

func newNativeFolderPicker(runner processRunner) folderPicker {
	return nativeFolderPicker{
		goos:       runtime.GOOS,
		runner:     runner,
		lookupPath: exec.LookPath,
	}
}

func (p nativeFolderPicker) Pick(ctx context.Context, prompt string) (string, error) {
	command, args, err := p.command(prompt)
	if err != nil {
		return "", err
	}
	output, err := p.runner.Run(ctx, command, args...)
	if err != nil {
		return "", fmt.Errorf("%w: %v", errFolderPickerCancelled, err)
	}
	path := strings.TrimSpace(string(output))
	if path == "" {
		return "", errFolderPickerCancelled
	}
	return path, nil
}

func (p nativeFolderPicker) Available() error {
	_, _, err := p.command("")
	return err
}

func (p nativeFolderPicker) command(prompt string) (string, []string, error) {
	switch p.goos {
	case "darwin":
		command, err := p.findCommand("osascript")
		if err != nil {
			return "", nil, err
		}
		return command, []string{"-e", fmt.Sprintf(`POSIX path of (choose folder with prompt %q)`, prompt)}, nil
	case "windows":
		command, err := p.findCommand("powershell.exe", "powershell", "pwsh")
		if err != nil {
			return "", nil, err
		}
		escapedPrompt := strings.ReplaceAll(prompt, "'", "''")
		script := "Add-Type -AssemblyName System.Windows.Forms; " +
			"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; " +
			"$dialog = New-Object System.Windows.Forms.FolderBrowserDialog; " +
			"$dialog.Description = '" + escapedPrompt + "'; " +
			"if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) " +
			"{ [Console]::Write($dialog.SelectedPath); exit 0 }; exit 1"
		return command, []string{"-NoProfile", "-STA", "-Command", script}, nil
	case "linux":
		command, err := p.findCommand("zenity")
		if err != nil {
			return "", nil, err
		}
		return command, []string{"--file-selection", "--directory", "--title", prompt}, nil
	default:
		return "", nil, fmt.Errorf("%w: %s", errFolderPickerUnavailable, p.goos)
	}
}

func (p nativeFolderPicker) findCommand(names ...string) (string, error) {
	for _, name := range names {
		path, err := p.lookupPath(name)
		if err == nil {
			return path, nil
		}
	}
	return "", fmt.Errorf("%w: %s", errFolderPickerUnavailable, strings.Join(names, ", "))
}
