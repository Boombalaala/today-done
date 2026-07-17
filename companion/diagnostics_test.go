package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

type diagnosticProcessRunner struct {
	missing  map[string]bool
	versions map[string]string
}

func (r diagnosticProcessRunner) Run(_ context.Context, name string, _ ...string) ([]byte, error) {
	if r.missing[name] {
		return nil, errors.New("not found")
	}
	if version := r.versions[name]; version != "" {
		return []byte(version), nil
	}
	switch name {
	case "node":
		return []byte("v24.0.0\n"), nil
	case "go":
		return []byte("go version go1.26 darwin/arm64\n"), nil
	case "git":
		return []byte("git version 2.50.0\n"), nil
	case "lark-cli":
		return []byte("1.0.70\n"), nil
	default:
		return nil, errors.New("unexpected command")
	}
}

func TestDiagnosticsRejectsUnsupportedRuntimeVersions(t *testing.T) {
	srv := &server{
		runner: fakeRunner{auth: `{}`},
		process: diagnosticProcessRunner{versions: map[string]string{
			"node": "v22.12.0\n",
			"go":   "go version go1.22.12 darwin/arm64\n",
		}},
		picker:    fakeFolderPicker{},
		statePath: filepath.Join(t.TempDir(), "state.json"),
	}
	response := srv.diagnostics(context.Background())
	for _, check := range response.Checks {
		if check.ID == "node" || check.ID == "go" {
			if check.State != diagnosticError || !strings.Contains(check.Detail, "需要") {
				t.Fatalf("expected unsupported %s version, got %#v", check.ID, check)
			}
		}
	}
}

func (f fakeFolderPicker) Available() error {
	return f.availableErr
}

func TestDiagnosticsReportsReadyEnvironment(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "state.json")
	srv := &server{
		runner:    fakeRunner{auth: `{"identities":{"user":{"status":"active","tokenStatus":"valid","scope":"calendar:calendar.event:read task:task:read vc:meeting.search:read vc:meeting:readonly vc:note:read"}}}`},
		process:   diagnosticProcessRunner{},
		picker:    fakeFolderPicker{},
		address:   "localhost:17619",
		statePath: statePath,
	}
	if err := srv.saveState(localState{GitRoots: []string{"/work/repo"}}); err != nil {
		t.Fatal(err)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/system/diagnostics", nil)
	srv.routes().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", recorder.Code, recorder.Body.String())
	}
	var response diagnosticsResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Address != "localhost:17619" || response.Sources.GitRoots != 1 || len(response.Checks) != 8 {
		t.Fatalf("unexpected diagnostics: %#v", response)
	}
	for _, check := range response.Checks {
		if check.ID != "sources" && check.State != diagnosticReady {
			t.Fatalf("expected %s to be ready, got %#v", check.ID, check)
		}
	}
}

func TestDiagnosticsReturnsFixesForMissingOptionalTools(t *testing.T) {
	srv := &server{
		runner:    fakeRunner{},
		process:   diagnosticProcessRunner{missing: map[string]bool{"lark-cli": true}},
		picker:    fakeFolderPicker{availableErr: errFolderPickerUnavailable},
		statePath: filepath.Join(t.TempDir(), "state.json"),
	}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/system/diagnostics", nil)
	srv.routes().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", recorder.Code, recorder.Body.String())
	}
	body := recorder.Body.String()
	for _, expected := range []string{"npx @larksuite/cli@latest install", "手动输入绝对路径", "尚未连接任何数据源"} {
		if !strings.Contains(body, expected) {
			t.Fatalf("expected response to contain %q: %s", expected, body)
		}
	}
}
