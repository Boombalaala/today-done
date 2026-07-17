package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

type fakeRunner struct {
	auth          string
	calendar      string
	tasks         string
	meetingSearch string
	meetingDetail string
	noteDetail    string
}

type fakeProcessRunner struct {
	gitRoot string
}

type fakeFolderPicker struct {
	path         string
	err          error
	availableErr error
}

func (f fakeFolderPicker) Pick(_ context.Context, _ string) (string, error) {
	return f.path, f.err
}

func (f fakeProcessRunner) Run(_ context.Context, name string, args ...string) ([]byte, error) {
	if name == "git" && len(args) >= 4 && args[len(args)-2] == "rev-parse" && args[len(args)-1] == "--show-toplevel" {
		return []byte(f.gitRoot + "\n"), nil
	}
	return []byte{}, nil
}

func (f fakeRunner) Run(_ context.Context, args ...string) ([]byte, error) {
	joined := strings.Join(args, " ")
	switch {
	case strings.HasPrefix(joined, "auth status"):
		return []byte(f.auth), nil
	case strings.HasPrefix(joined, "calendar +agenda"):
		return []byte(f.calendar), nil
	case strings.HasPrefix(joined, "task +get-my-tasks"):
		return []byte(f.tasks), nil
	case strings.HasPrefix(joined, "vc +search"):
		return []byte(f.meetingSearch), nil
	case strings.HasPrefix(joined, "vc meeting get"):
		return []byte(f.meetingDetail), nil
	case strings.HasPrefix(joined, "note +detail"):
		return []byte(f.noteDetail), nil
	default:
		return []byte(`{}`), nil
	}
}

func TestConnectRequiresValidUserAuth(t *testing.T) {
	srv := &server{
		runner:    fakeRunner{auth: `{"identities":{"user":{"status":"missing","tokenStatus":"expired","scope":"calendar:calendar.event:read task:task:read"}}}`},
		statePath: filepath.Join(t.TempDir(), "state.json"),
	}
	req := httptest.NewRequest(http.MethodPost, "/api/feishu/connect", nil)
	recorder := httptest.NewRecorder()
	srv.routes().ServeHTTP(recorder, req)
	if recorder.Code != http.StatusConflict {
		t.Fatalf("expected 409, got %d: %s", recorder.Code, recorder.Body.String())
	}
}

func TestConnectAndNormalizeToday(t *testing.T) {
	srv := &server{
		runner: fakeRunner{
			auth:          `{"identities":{"user":{"status":"active","userName":"测试用户","openId":"ou_test","tokenStatus":"valid","scope":"calendar:calendar.event:read task:task:read vc:meeting.search:read vc:meeting:readonly vc:note:read"}}}`,
			calendar:      `{"ok":true,"identity":"user","data":[{"event_id":"evt_1","summary":"产品评审","start_time":{"datetime":"2026-07-16T16:00:00+08:00","timezone":"Asia/Shanghai"},"end_time":{"datetime":"2026-07-16T17:00:00+08:00","timezone":"Asia/Shanghai"},"self_rsvp_status":"accept"}]}`,
			tasks:         `{"tasks":[{"guid":"task_1","summary":"完善日报","due":{"timestamp":"1784217600000"}}]}`,
			meetingSearch: `{"ok":true,"data":{"items":[{"id":"meeting_1","display_info":"产品评审"}],"has_more":false,"page_token":""}}`,
			meetingDetail: `{"ok":true,"data":{"meeting":{"id":"meeting_1","topic":"产品评审","start_time":"1784190600","end_time":"1784194200","note_id":"note_1","participants":[{"id":"ou_test","in_meeting_duration":"1800"}]}}}`,
			noteDetail:    `{"ok":true,"data":{"note":{"note_id":"note_1","note_display_type":"normal","note_doc_token":"doc_1","verbatim_doc_token":"verbatim_1"}}}`,
		},
		statePath: filepath.Join(t.TempDir(), "state.json"),
	}

	connectReq := httptest.NewRequest(http.MethodPost, "/api/feishu/connect", nil)
	connectRecorder := httptest.NewRecorder()
	srv.routes().ServeHTTP(connectRecorder, connectReq)
	if connectRecorder.Code != http.StatusOK {
		t.Fatalf("connect failed: %d %s", connectRecorder.Code, connectRecorder.Body.String())
	}

	todayReq := httptest.NewRequest(http.MethodGet, "/api/feishu/today", nil)
	todayRecorder := httptest.NewRecorder()
	srv.routes().ServeHTTP(todayRecorder, todayReq)
	if todayRecorder.Code != http.StatusOK {
		t.Fatalf("today failed: %d %s", todayRecorder.Code, todayRecorder.Body.String())
	}
	var response todayResponse
	if err := json.Unmarshal(todayRecorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if len(response.Calendar) != 1 || response.Calendar[0].Summary != "产品评审" {
		t.Fatalf("unexpected calendar: %#v", response.Calendar)
	}
	if len(response.Tasks) != 1 || response.Tasks[0].Summary != "完善日报" {
		t.Fatalf("unexpected tasks: %#v", response.Tasks)
	}
	if len(response.Meetings) != 1 || response.Meetings[0].Topic != "产品评审" || response.Meetings[0].Duration != 1800 || !response.Meetings[0].NoteReadable {
		t.Fatalf("unexpected meetings: %#v", response.Meetings)
	}
	if _, err := time.Parse(time.RFC3339, response.Calendar[0].Start); err != nil {
		t.Fatalf("invalid normalized time: %v", err)
	}
}

func TestRejectsNonLocalOrigin(t *testing.T) {
	srv := &server{runner: fakeRunner{}, statePath: filepath.Join(t.TempDir(), "state.json")}
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	req.Header.Set("Origin", "https://example.com")
	recorder := httptest.NewRecorder()
	srv.routes().ServeHTTP(recorder, req)
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("expected forbidden, got %d", recorder.Code)
	}
}

func TestLocalSourceAuthorizationPreservesIndependentState(t *testing.T) {
	root := t.TempDir()
	gitRoot := filepath.Join(root, "repo")
	docsRoot := filepath.Join(root, "docs")
	if err := os.MkdirAll(gitRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(docsRoot, 0o700); err != nil {
		t.Fatal(err)
	}

	srv := &server{
		runner:    fakeRunner{},
		process:   fakeProcessRunner{gitRoot: gitRoot},
		statePath: filepath.Join(root, "state.json"),
	}
	if err := srv.saveState(localState{FeishuConsent: true}); err != nil {
		t.Fatal(err)
	}

	gitRecorder := httptest.NewRecorder()
	gitRequest := httptest.NewRequest(http.MethodPost, "/api/git/connect", strings.NewReader(`{"path":`+strconv.Quote(gitRoot)+`}`))
	srv.routes().ServeHTTP(gitRecorder, gitRequest)
	if gitRecorder.Code != http.StatusOK {
		t.Fatalf("git connect failed: %d %s", gitRecorder.Code, gitRecorder.Body.String())
	}

	docsRecorder := httptest.NewRecorder()
	docsRequest := httptest.NewRequest(http.MethodPost, "/api/docs/connect", strings.NewReader(`{"path":`+strconv.Quote(docsRoot)+`}`))
	srv.routes().ServeHTTP(docsRecorder, docsRequest)
	if docsRecorder.Code != http.StatusOK {
		t.Fatalf("docs connect failed: %d %s", docsRecorder.Code, docsRecorder.Body.String())
	}

	state, err := srv.loadState()
	if err != nil {
		t.Fatal(err)
	}
	if !state.FeishuConsent || len(state.GitRoots) != 1 || len(state.DocRoots) != 1 {
		t.Fatalf("authorization state was not preserved independently: %#v", state)
	}

	removeRecorder := httptest.NewRecorder()
	removeRequest := httptest.NewRequest(http.MethodPost, "/api/git/remove", strings.NewReader(`{"path":`+strconv.Quote(gitRoot)+`}`))
	srv.routes().ServeHTTP(removeRecorder, removeRequest)
	if removeRecorder.Code != http.StatusOK {
		t.Fatalf("git remove failed: %d %s", removeRecorder.Code, removeRecorder.Body.String())
	}
	state, err = srv.loadState()
	if err != nil {
		t.Fatal(err)
	}
	if len(state.GitRoots) != 0 || len(state.DocRoots) != 1 || !state.FeishuConsent {
		t.Fatalf("removing git root changed unrelated authorization: %#v", state)
	}
}

func TestLocalSourceRejectsRelativeAndNonGitPaths(t *testing.T) {
	root := t.TempDir()
	srv := &server{
		runner:    fakeRunner{},
		process:   fakeProcessRunner{},
		statePath: filepath.Join(root, "state.json"),
	}

	for _, path := range []string{"relative/path", root} {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/api/git/connect", strings.NewReader(`{"path":`+strconv.Quote(path)+`}`))
		srv.routes().ServeHTTP(recorder, request)
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("expected %q to be rejected, got %d: %s", path, recorder.Code, recorder.Body.String())
		}
	}
}

func TestLocalSourceStatusUsesEmptyArray(t *testing.T) {
	status := newLocalSourceStatus(nil)
	data, err := json.Marshal(status)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != `{"connected":false,"roots":[]}` {
		t.Fatalf("expected a stable empty roots array, got %s", data)
	}
}

func TestFolderPickerConnectsSelectedDirectory(t *testing.T) {
	docsRoot := t.TempDir()
	srv := &server{
		runner:    fakeRunner{},
		picker:    fakeFolderPicker{path: docsRoot},
		statePath: filepath.Join(t.TempDir(), "state.json"),
	}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/docs/pick", nil)
	srv.routes().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("picker connect failed: %d %s", recorder.Code, recorder.Body.String())
	}
	state, err := srv.loadState()
	if err != nil {
		t.Fatal(err)
	}
	resolvedDocsRoot, err := filepath.EvalSymlinks(docsRoot)
	if err != nil {
		t.Fatal(err)
	}
	if len(state.DocRoots) != 1 || state.DocRoots[0] != resolvedDocsRoot {
		t.Fatalf("unexpected document roots: %#v", state.DocRoots)
	}
}

func TestFolderPickerUnavailableFallsBackToManualPath(t *testing.T) {
	srv := &server{
		runner:    fakeRunner{},
		picker:    fakeFolderPicker{err: errFolderPickerUnavailable},
		statePath: filepath.Join(t.TempDir(), "state.json"),
	}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/docs/pick", nil)
	srv.routes().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusNotImplemented {
		t.Fatalf("expected 501, got %d: %s", recorder.Code, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "手动输入绝对路径") {
		t.Fatalf("expected manual path guidance, got %s", recorder.Body.String())
	}
}
