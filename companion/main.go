package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	defaultAddress = "localhost:17619"
	stateFile      = "work/companion-state.json"
)

var requiredScopes = []string{
	"calendar:calendar.event:read",
	"task:task:read",
	"vc:meeting.search:read",
	"vc:meeting:readonly",
	"vc:note:read",
}

type commandRunner interface {
	Run(ctx context.Context, args ...string) ([]byte, error)
}

type processRunner interface {
	Run(ctx context.Context, name string, args ...string) ([]byte, error)
}

type larkRunner struct{}

type localProcessRunner struct{}

func (larkRunner) Run(ctx context.Context, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "lark-cli", args...)
	cmd.Env = append(os.Environ(),
		"LARKSUITE_CLI_NO_UPDATE_NOTIFIER=1",
		"LARKSUITE_CLI_NO_SKILLS_NOTIFIER=1",
	)
	output, err := cmd.CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("lark-cli failed: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return output, nil
}

func (localProcessRunner) Run(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	output, err := cmd.CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("%s failed: %w: %s", name, err, strings.TrimSpace(string(output)))
	}
	return output, nil
}

type localState struct {
	FeishuConsent bool     `json:"feishuConsent"`
	GitRoots      []string `json:"gitRoots,omitempty"`
	DocRoots      []string `json:"docRoots,omitempty"`
}

type server struct {
	runner    commandRunner
	process   processRunner
	picker    folderPicker
	address   string
	statePath string
	mu        sync.Mutex
}

type userIdentity struct {
	Status      string `json:"status"`
	UserName    string `json:"userName"`
	OpenID      string `json:"openId"`
	TokenStatus string `json:"tokenStatus"`
	Scope       string `json:"scope"`
}

type authEnvelope struct {
	Identities struct {
		User userIdentity `json:"user"`
	} `json:"identities"`
}

type feishuStatus struct {
	Authenticated bool     `json:"authenticated"`
	Connected     bool     `json:"connected"`
	UserName      string   `json:"userName,omitempty"`
	MissingScopes []string `json:"missingScopes,omitempty"`
	UserOpenID    string   `json:"-"`
}

type agendaItem struct {
	ID      string `json:"id"`
	Summary string `json:"summary"`
	Start   string `json:"start"`
	End     string `json:"end"`
	RSVP    string `json:"rsvp,omitempty"`
}

type taskItem struct {
	ID      string `json:"id"`
	Summary string `json:"summary"`
	Due     string `json:"due,omitempty"`
}

type meetingItem struct {
	ID           string `json:"id"`
	Topic        string `json:"topic"`
	Start        string `json:"start"`
	End          string `json:"end"`
	Duration     int64  `json:"durationSeconds"`
	NoteExists   bool   `json:"noteExists"`
	NoteReadable bool   `json:"noteReadable"`
}

type todayResponse struct {
	Date     string        `json:"date"`
	Calendar []agendaItem  `json:"calendar"`
	Tasks    []taskItem    `json:"tasks"`
	Meetings []meetingItem `json:"meetings"`
}

type localSourceStatus struct {
	Connected bool     `json:"connected"`
	Roots     []string `json:"roots"`
}

type pathRequest struct {
	Path string `json:"path"`
}

func main() {
	address := os.Getenv("TODAY_DID_COMPANION_ADDR")
	if address == "" {
		address = defaultAddress
	}
	statePath := os.Getenv("TODAY_DID_STATE_PATH")
	if statePath == "" {
		statePath = stateFile
	}

	process := localProcessRunner{}
	srv := &server{
		runner:    larkRunner{},
		process:   process,
		picker:    newNativeFolderPicker(process),
		address:   address,
		statePath: statePath,
	}
	httpServer := &http.Server{
		Addr:              address,
		Handler:           srv.routes(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Printf("Today, Done. companion listening on http://%s", address)
	if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", s.health)
	mux.HandleFunc("GET /api/system/diagnostics", s.getDiagnostics)
	mux.HandleFunc("GET /api/feishu/status", s.getFeishuStatus)
	mux.HandleFunc("POST /api/feishu/connect", s.connectFeishu)
	mux.HandleFunc("POST /api/feishu/disconnect", s.disconnectFeishu)
	mux.HandleFunc("GET /api/feishu/today", s.getFeishuToday)
	mux.HandleFunc("GET /api/git/status", s.getGitStatus)
	mux.HandleFunc("POST /api/git/connect", s.connectGit)
	mux.HandleFunc("POST /api/git/pick", s.pickGit)
	mux.HandleFunc("POST /api/git/remove", s.removeGit)
	mux.HandleFunc("POST /api/git/disconnect", s.disconnectGit)
	mux.HandleFunc("GET /api/git/today", s.getGitToday)
	mux.HandleFunc("GET /api/docs/status", s.getDocsStatus)
	mux.HandleFunc("POST /api/docs/connect", s.connectDocs)
	mux.HandleFunc("POST /api/docs/pick", s.pickDocs)
	mux.HandleFunc("POST /api/docs/remove", s.removeDocs)
	mux.HandleFunc("POST /api/docs/disconnect", s.disconnectDocs)
	mux.HandleFunc("GET /api/docs/today", s.getDocsToday)
	return s.cors(mux)
}

func (s *server) cors(next http.Handler) http.Handler {
	allowed := map[string]bool{
		"http://localhost:17616": true,
		"http://127.0.0.1:17616": true,
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && !allowed[origin] {
			writeError(w, http.StatusForbidden, "ORIGIN_NOT_ALLOWED", "只允许本地页面访问数据助手")
			return
		}
		if origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
		}
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *server) getFeishuStatus(w http.ResponseWriter, r *http.Request) {
	status, err := s.feishuStatus(r.Context())
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "LARK_STATUS_FAILED", "无法检查飞书授权状态")
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *server) connectFeishu(w http.ResponseWriter, r *http.Request) {
	status, err := s.feishuStatus(r.Context())
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "LARK_STATUS_FAILED", "无法检查飞书授权状态")
		return
	}
	if !status.Authenticated {
		writeError(w, http.StatusConflict, "AUTH_REQUIRED", "需要先完成飞书用户授权")
		return
	}
	if len(status.MissingScopes) > 0 {
		writeError(w, http.StatusConflict, "MISSING_SCOPES", "飞书授权缺少日历或任务只读权限")
		return
	}
	state, _ := s.loadState()
	state.FeishuConsent = true
	if err := s.saveState(state); err != nil {
		writeError(w, http.StatusInternalServerError, "STATE_WRITE_FAILED", "无法保存本机授权选择")
		return
	}
	status.Connected = true
	writeJSON(w, http.StatusOK, status)
}

func (s *server) disconnectFeishu(w http.ResponseWriter, _ *http.Request) {
	state, _ := s.loadState()
	state.FeishuConsent = false
	if err := s.saveState(state); err != nil {
		writeError(w, http.StatusInternalServerError, "STATE_WRITE_FAILED", "无法更新本机授权选择")
		return
	}
	writeJSON(w, http.StatusOK, feishuStatus{})
}

func (s *server) getGitStatus(w http.ResponseWriter, _ *http.Request) {
	state, _ := s.loadState()
	writeJSON(w, http.StatusOK, newLocalSourceStatus(state.GitRoots))
}

func (s *server) getDocsStatus(w http.ResponseWriter, _ *http.Request) {
	state, _ := s.loadState()
	writeJSON(w, http.StatusOK, newLocalSourceStatus(state.DocRoots))
}

func (s *server) connectGit(w http.ResponseWriter, r *http.Request) {
	s.connectLocalSource(w, r, "git", "")
}

func (s *server) connectDocs(w http.ResponseWriter, r *http.Request) {
	s.connectLocalSource(w, r, "docs", "")
}

func (s *server) pickGit(w http.ResponseWriter, r *http.Request) {
	s.connectLocalSource(w, r, "git", "选择一个 Git 仓库")
}

func (s *server) pickDocs(w http.ResponseWriter, r *http.Request) {
	s.connectLocalSource(w, r, "docs", "选择工作文档文件夹")
}

func (s *server) removeGit(w http.ResponseWriter, r *http.Request) {
	s.removeLocalRoot(w, r, "git")
}

func (s *server) removeDocs(w http.ResponseWriter, r *http.Request) {
	s.removeLocalRoot(w, r, "docs")
}

func (s *server) disconnectGit(w http.ResponseWriter, _ *http.Request) {
	s.clearLocalRoots(w, "git")
}

func (s *server) disconnectDocs(w http.ResponseWriter, _ *http.Request) {
	s.clearLocalRoots(w, "docs")
}

func (s *server) connectLocalSource(w http.ResponseWriter, r *http.Request, kind, pickerPrompt string) {
	path := ""
	if pickerPrompt != "" {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
		defer cancel()
		selectedPath, err := s.folderPicker().Pick(ctx, pickerPrompt)
		if err != nil {
			if errors.Is(err, errFolderPickerUnavailable) {
				writeError(w, http.StatusNotImplemented, "PICKER_UNAVAILABLE", "当前系统没有可用的图形目录选择器，请手动输入绝对路径")
				return
			}
			writeError(w, http.StatusBadRequest, "PICK_CANCELLED", "没有选择文件夹")
			return
		}
		path = selectedPath
	} else {
		var request pathRequest
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&request); err != nil {
			writeError(w, http.StatusBadRequest, "INVALID_PATH", "请输入有效的文件夹路径")
			return
		}
		path = request.Path
	}

	root, err := s.validateLocalRoot(r.Context(), kind, path)
	if err != nil {
		message := "请选择一个可读取的工作文档文件夹"
		if kind == "git" {
			message = "请选择一个有效的 Git 仓库"
		}
		writeError(w, http.StatusBadRequest, "INVALID_ROOT", message)
		return
	}

	state, _ := s.loadState()
	if kind == "git" {
		state.GitRoots = appendUniqueRoot(state.GitRoots, root)
	} else {
		state.DocRoots = appendUniqueRoot(state.DocRoots, root)
	}
	if err := s.saveState(state); err != nil {
		writeError(w, http.StatusInternalServerError, "STATE_WRITE_FAILED", "无法保存本机授权范围")
		return
	}
	if kind == "git" {
		writeJSON(w, http.StatusOK, newLocalSourceStatus(state.GitRoots))
	} else {
		writeJSON(w, http.StatusOK, newLocalSourceStatus(state.DocRoots))
	}
}

func (s *server) removeLocalRoot(w http.ResponseWriter, r *http.Request, kind string) {
	var request pathRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil || strings.TrimSpace(request.Path) == "" {
		writeError(w, http.StatusBadRequest, "INVALID_PATH", "缺少要撤销的文件夹路径")
		return
	}
	target := filepath.Clean(strings.TrimSpace(request.Path))
	if resolved, err := filepath.EvalSymlinks(target); err == nil {
		target = resolved
	}
	state, _ := s.loadState()
	if kind == "git" {
		state.GitRoots = removeRoot(state.GitRoots, target)
	} else {
		state.DocRoots = removeRoot(state.DocRoots, target)
	}
	if err := s.saveState(state); err != nil {
		writeError(w, http.StatusInternalServerError, "STATE_WRITE_FAILED", "无法撤销本机授权范围")
		return
	}
	if kind == "git" {
		writeJSON(w, http.StatusOK, newLocalSourceStatus(state.GitRoots))
	} else {
		writeJSON(w, http.StatusOK, newLocalSourceStatus(state.DocRoots))
	}
}

func (s *server) clearLocalRoots(w http.ResponseWriter, kind string) {
	state, _ := s.loadState()
	if kind == "git" {
		state.GitRoots = nil
	} else {
		state.DocRoots = nil
	}
	if err := s.saveState(state); err != nil {
		writeError(w, http.StatusInternalServerError, "STATE_WRITE_FAILED", "无法断开本机数据源")
		return
	}
	writeJSON(w, http.StatusOK, newLocalSourceStatus(nil))
}

func (s *server) getFeishuToday(w http.ResponseWriter, r *http.Request) {
	status, err := s.feishuStatus(r.Context())
	if err != nil || !status.Connected {
		writeError(w, http.StatusUnauthorized, "NOT_CONNECTED", "请先连接飞书")
		return
	}

	location, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "TIMEZONE_FAILED", "无法加载本地时区")
		return
	}
	now := time.Now().In(location)
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, location)
	end := now

	calendarRaw, err := s.runLark(r.Context(), "calendar", "+agenda", "--as", "user", "--start", start.Format(time.RFC3339), "--end", end.Format(time.RFC3339), "--json")
	if err != nil {
		writeError(w, http.StatusBadGateway, "CALENDAR_READ_FAILED", "读取飞书日历失败")
		return
	}
	tasksRaw, err := s.runLark(r.Context(), "task", "+get-my-tasks", "--as", "user", "--complete=false", "--due-end", end.Format(time.RFC3339), "--json")
	if err != nil {
		writeError(w, http.StatusBadGateway, "TASK_READ_FAILED", "读取飞书任务失败")
		return
	}
	meetings, err := s.readMeetings(r.Context(), start, end, status.UserOpenID, location)
	if err != nil {
		writeError(w, http.StatusBadGateway, "MEETING_READ_FAILED", "读取飞书实际参会记录失败")
		return
	}

	writeJSON(w, http.StatusOK, todayResponse{
		Date:     start.Format("2006-01-02"),
		Calendar: normalizeAgenda(calendarRaw, location),
		Tasks:    normalizeTasks(tasksRaw, location),
		Meetings: meetings,
	})
}

func (s *server) runLark(parent context.Context, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	return s.runner.Run(ctx, args...)
}

func (s *server) processRunner() processRunner {
	if s.process != nil {
		return s.process
	}
	return localProcessRunner{}
}

func (s *server) folderPicker() folderPicker {
	if s.picker != nil {
		return s.picker
	}
	return newNativeFolderPicker(s.processRunner())
}

func (s *server) validateLocalRoot(ctx context.Context, kind, rawPath string) (string, error) {
	path := strings.TrimSpace(rawPath)
	if path == "" || !filepath.IsAbs(path) {
		return "", errors.New("path must be absolute")
	}
	resolved, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil {
		return "", err
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.IsDir() {
		return "", errors.New("path must be a directory")
	}
	if kind == "docs" {
		return resolved, nil
	}
	if kind != "git" {
		return "", errors.New("unsupported local source")
	}

	checkCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	output, err := s.processRunner().Run(checkCtx, "git", "-C", resolved, "rev-parse", "--show-toplevel")
	if err != nil {
		return "", err
	}
	repoRoot := strings.TrimSpace(string(output))
	if repoRoot == "" || !filepath.IsAbs(repoRoot) {
		return "", errors.New("git returned an invalid repository root")
	}
	return filepath.EvalSymlinks(filepath.Clean(repoRoot))
}

func newLocalSourceStatus(roots []string) localSourceStatus {
	copyRoots := append([]string{}, roots...)
	slices.Sort(copyRoots)
	return localSourceStatus{Connected: len(copyRoots) > 0, Roots: copyRoots}
}

func appendUniqueRoot(roots []string, root string) []string {
	cleanRoot := filepath.Clean(root)
	for _, existing := range roots {
		if filepath.Clean(existing) == cleanRoot {
			return roots
		}
	}
	return append(roots, cleanRoot)
}

func removeRoot(roots []string, target string) []string {
	cleanTarget := filepath.Clean(target)
	kept := make([]string, 0, len(roots))
	for _, root := range roots {
		if filepath.Clean(root) != cleanTarget {
			kept = append(kept, root)
		}
	}
	return kept
}

func (s *server) feishuStatus(ctx context.Context) (feishuStatus, error) {
	raw, err := s.runLark(ctx, "auth", "status", "--json", "--verify")
	if err != nil {
		return feishuStatus{}, err
	}
	var auth authEnvelope
	if err := json.Unmarshal(raw, &auth); err != nil {
		return feishuStatus{}, err
	}
	user := auth.Identities.User
	authenticated := user.TokenStatus == "valid" && user.Status != "missing"
	granted := strings.Fields(user.Scope)
	missing := make([]string, 0, len(requiredScopes))
	for _, scope := range requiredScopes {
		if !slices.Contains(granted, scope) {
			missing = append(missing, scope)
		}
	}
	state, _ := s.loadState()
	return feishuStatus{
		Authenticated: authenticated,
		Connected:     authenticated && len(missing) == 0 && state.FeishuConsent,
		UserName:      user.UserName,
		MissingScopes: missing,
		UserOpenID:    user.OpenID,
	}, nil
}

func (s *server) readMeetings(ctx context.Context, start, end time.Time, userOpenID string, location *time.Location) ([]meetingItem, error) {
	if userOpenID == "" {
		return nil, errors.New("missing user open id")
	}

	meetingIDs := []string{}
	pageToken := ""
	for len(meetingIDs) < 50 {
		args := []string{
			"vc", "+search", "--as", "user",
			"--participant-ids", userOpenID,
			"--start", start.Format(time.RFC3339),
			"--end", end.Format(time.RFC3339),
			"--page-size", "30", "--format", "json",
		}
		if pageToken != "" {
			args = append(args, "--page-token", pageToken)
		}
		raw, err := s.runLark(ctx, args...)
		if err != nil {
			return nil, err
		}
		ids, hasMore, nextToken := normalizeMeetingSearch(raw)
		for _, id := range ids {
			if !slices.Contains(meetingIDs, id) {
				meetingIDs = append(meetingIDs, id)
			}
		}
		if !hasMore || nextToken == "" || nextToken == pageToken {
			break
		}
		pageToken = nextToken
	}

	items := make([]meetingItem, 0, len(meetingIDs))
	for _, id := range meetingIDs {
		params, err := json.Marshal(map[string]any{"meeting_id": id, "with_participants": true})
		if err != nil {
			return nil, err
		}
		raw, err := s.runLark(ctx, "vc", "meeting", "get", "--as", "user", "--params", string(params), "--format", "json")
		if err != nil {
			return nil, err
		}
		item, noteID, ok := normalizeMeetingDetail(raw, userOpenID, location)
		if !ok {
			continue
		}
		item.NoteExists = noteID != ""
		if noteID != "" {
			noteRaw, noteErr := s.runLark(ctx, "note", "+detail", "--as", "user", "--note-id", noteID, "--format", "json")
			if noteErr == nil {
				item.NoteReadable = normalizeNoteReadable(noteRaw)
			}
		}
		items = append(items, item)
	}

	slices.SortFunc(items, func(a, b meetingItem) int { return strings.Compare(a.Start, b.Start) })
	return items, nil
}

func (s *server) loadState() (localState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, err := os.ReadFile(s.statePath)
	if errors.Is(err, os.ErrNotExist) {
		return localState{}, nil
	}
	if err != nil {
		return localState{}, err
	}
	var state localState
	return state, json.Unmarshal(data, &state)
}

func (s *server) saveState(state localState) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(s.statePath), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.statePath, data, 0o600)
}

func normalizeMeetingSearch(raw []byte) ([]string, bool, string) {
	var envelope map[string]any
	if json.Unmarshal(raw, &envelope) != nil {
		return nil, false, ""
	}
	data, _ := envelope["data"].(map[string]any)
	if data == nil {
		data = envelope
	}
	ids := []string{}
	if items, ok := data["items"].([]any); ok {
		for _, value := range items {
			obj, _ := value.(map[string]any)
			if id := firstString(obj, "id", "meeting_id"); id != "" && !slices.Contains(ids, id) {
				ids = append(ids, id)
			}
		}
	}
	hasMore, _ := data["has_more"].(bool)
	return ids, hasMore, firstString(data, "page_token")
}

func normalizeMeetingDetail(raw []byte, userOpenID string, location *time.Location) (meetingItem, string, bool) {
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return meetingItem{}, "", false
	}
	var meeting map[string]any
	walkObjects(value, func(obj map[string]any) {
		if meeting != nil {
			return
		}
		if firstString(obj, "id", "meeting_id") != "" && firstString(obj, "topic") != "" {
			if _, ok := obj["participants"]; ok {
				meeting = obj
			}
		}
	})
	if meeting == nil {
		return meetingItem{}, "", false
	}

	duration := int64(0)
	participated := false
	if participants, ok := meeting["participants"].([]any); ok {
		for _, value := range participants {
			participant, _ := value.(map[string]any)
			if firstString(participant, "id", "open_id") != userOpenID {
				continue
			}
			participated = true
			duration = int64Value(firstValue(participant, "in_meeting_duration", "duration"))
			break
		}
	}
	if !participated {
		return meetingItem{}, "", false
	}

	item := meetingItem{
		ID:       firstString(meeting, "id", "meeting_id"),
		Topic:    strings.TrimSpace(firstString(meeting, "topic")),
		Start:    normalizeTime(firstValue(meeting, "start_time", "startTime"), location),
		End:      normalizeTime(firstValue(meeting, "end_time", "endTime"), location),
		Duration: duration,
	}
	if item.ID == "" || item.Topic == "" || item.Start == "" {
		return meetingItem{}, "", false
	}
	return item, firstString(meeting, "note_id", "noteId"), true
}

func normalizeNoteReadable(raw []byte) bool {
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return false
	}
	readable := false
	walkObjects(value, func(obj map[string]any) {
		if readable {
			return
		}
		readable = firstString(obj, "note_doc_token", "verbatim_doc_token") != "" || firstString(obj, "note_display_type") == "unified"
	})
	return readable
}

func normalizeAgenda(raw []byte, location *time.Location) []agendaItem {
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return []agendaItem{}
	}
	items := []agendaItem{}
	seen := map[string]bool{}
	walkObjects(value, func(obj map[string]any) {
		id := firstString(obj, "event_id", "eventId", "id")
		summary := strings.TrimSpace(firstString(obj, "summary", "title"))
		if id == "" || summary == "" || seen[id] {
			return
		}
		start := normalizeTime(firstValue(obj, "start_time", "startTime", "start"), location)
		end := normalizeTime(firstValue(obj, "end_time", "endTime", "end"), location)
		if start == "" && end == "" {
			return
		}
		seen[id] = true
		items = append(items, agendaItem{ID: id, Summary: summary, Start: start, End: end, RSVP: firstString(obj, "self_rsvp_status", "selfRsvpStatus")})
	})
	slices.SortFunc(items, func(a, b agendaItem) int { return strings.Compare(a.Start, b.Start) })
	return items
}

func normalizeTasks(raw []byte, location *time.Location) []taskItem {
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return []taskItem{}
	}
	items := []taskItem{}
	seen := map[string]bool{}
	walkObjects(value, func(obj map[string]any) {
		id := firstString(obj, "guid", "task_id", "taskId", "id")
		summary := strings.TrimSpace(firstString(obj, "summary", "title"))
		if id == "" || summary == "" || seen[id] {
			return
		}
		seen[id] = true
		items = append(items, taskItem{ID: id, Summary: summary, Due: normalizeTime(firstValue(obj, "due", "due_time", "dueTime"), location)})
	})
	slices.SortFunc(items, func(a, b taskItem) int {
		if a.Due == "" && b.Due != "" {
			return 1
		}
		if a.Due != "" && b.Due == "" {
			return -1
		}
		return strings.Compare(a.Due, b.Due)
	})
	return items
}

func walkObjects(value any, visit func(map[string]any)) {
	switch typed := value.(type) {
	case map[string]any:
		visit(typed)
		for _, child := range typed {
			walkObjects(child, visit)
		}
	case []any:
		for _, child := range typed {
			walkObjects(child, visit)
		}
	}
}

func firstValue(obj map[string]any, keys ...string) any {
	for _, key := range keys {
		if value, ok := obj[key]; ok {
			return value
		}
	}
	return nil
}

func firstString(obj map[string]any, keys ...string) string {
	for _, key := range keys {
		if value, ok := obj[key]; ok {
			if text, ok := value.(string); ok {
				return text
			}
		}
	}
	return ""
}

func normalizeTime(value any, location *time.Location) string {
	if value == nil {
		return ""
	}
	if obj, ok := value.(map[string]any); ok {
		value = firstValue(obj, "datetime", "timestamp", "time", "start_time", "end_time")
	}
	var timestamp int64
	switch typed := value.(type) {
	case string:
		if parsed, err := time.Parse(time.RFC3339, typed); err == nil {
			return parsed.In(location).Format(time.RFC3339)
		}
		timestamp, _ = strconv.ParseInt(typed, 10, 64)
	case float64:
		timestamp = int64(typed)
	case json.Number:
		timestamp, _ = typed.Int64()
	}
	if timestamp == 0 {
		return ""
	}
	if timestamp > 1_000_000_000_000 {
		timestamp /= 1000
	}
	return time.Unix(timestamp, 0).In(location).Format(time.RFC3339)
}

func int64Value(value any) int64 {
	switch typed := value.(type) {
	case string:
		parsed, _ := strconv.ParseInt(typed, 10, 64)
		return parsed
	case float64:
		return int64(typed)
	case json.Number:
		parsed, _ := typed.Int64()
		return parsed
	default:
		return 0
	}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": message}})
}
