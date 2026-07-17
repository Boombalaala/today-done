package main

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type diagnosticState string

const (
	diagnosticReady   diagnosticState = "ready"
	diagnosticWarning diagnosticState = "warning"
	diagnosticError   diagnosticState = "error"
)

type diagnosticCheck struct {
	ID      string          `json:"id"`
	Label   string          `json:"label"`
	State   diagnosticState `json:"state"`
	Detail  string          `json:"detail"`
	Command string          `json:"command,omitempty"`
}

type diagnosticSources struct {
	FeishuConnected bool `json:"feishuConnected"`
	GitRoots        int  `json:"gitRoots"`
	DocumentRoots   int  `json:"documentRoots"`
}

type diagnosticsResponse struct {
	Platform string            `json:"platform"`
	Address  string            `json:"address"`
	Checks   []diagnosticCheck `json:"checks"`
	Sources  diagnosticSources `json:"sources"`
}

func (s *server) getDiagnostics(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.diagnostics(r.Context()))
}

func (s *server) diagnostics(ctx context.Context) diagnosticsResponse {
	checks := []diagnosticCheck{
		{ID: "companion", Label: "本地数据助手", State: diagnosticReady, Detail: "正在监听 " + s.companionAddress()},
		{ID: "node", Label: "Node.js", State: diagnosticError, Detail: "未检测到 Node.js 22.13 或更高版本"},
		{ID: "go", Label: "Go", State: diagnosticError, Detail: "未检测到 Go 1.23 或更高版本"},
		{ID: "git", Label: "Git", State: diagnosticError, Detail: "未检测到 Git"},
		{ID: "lark-cli", Label: "飞书 CLI", State: diagnosticWarning, Detail: "未安装飞书 CLI；飞书数据源暂不可用", Command: "npx @larksuite/cli@latest install"},
	}

	checks[1] = s.versionCheck(ctx, "node", "Node.js", "node", []string{"--version"}, "未检测到 Node.js 22.13 或更高版本", "", 22, 13)
	checks[2] = s.versionCheck(ctx, "go", "Go", "go", []string{"version"}, "未检测到 Go 1.23 或更高版本", "", 1, 23)
	checks[3] = s.versionCheck(ctx, "git", "Git", "git", []string{"--version"}, "未检测到 Git", "", 0, 0)
	larkCheck := s.versionCheck(ctx, "lark-cli", "飞书 CLI", "lark-cli", []string{"--version"}, "未安装飞书 CLI；飞书数据源暂不可用", "npx @larksuite/cli@latest install", 0, 0)
	if larkCheck.State != diagnosticReady {
		larkCheck.State = diagnosticWarning
	}
	checks[4] = larkCheck

	feishuCheck := diagnosticCheck{
		ID:      "feishu-auth",
		Label:   "飞书授权",
		State:   diagnosticWarning,
		Detail:  "安装飞书 CLI 后才能检查登录状态",
		Command: feishuLoginCommand(),
	}
	var feishuStatusValue feishuStatus
	if larkCheck.State == diagnosticReady {
		authCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		status, err := s.feishuStatus(authCtx)
		cancel()
		if err != nil {
			feishuCheck.Detail = "无法验证飞书登录状态；登录可能已过期"
		} else {
			feishuStatusValue = status
			switch {
			case !status.Authenticated:
				feishuCheck.Detail = "尚未完成飞书用户登录"
			case len(status.MissingScopes) > 0:
				feishuCheck.Detail = fmt.Sprintf("登录有效，但缺少 %d 项只读权限", len(status.MissingScopes))
			default:
				feishuCheck.State = diagnosticReady
				feishuCheck.Detail = "登录有效，所需只读权限完整"
				feishuCheck.Command = ""
			}
		}
	}
	checks = append(checks, feishuCheck)

	pickerCheck := diagnosticCheck{ID: "folder-picker", Label: "目录选择器", State: diagnosticReady, Detail: folderPickerLabel(runtime.GOOS)}
	if checker, ok := s.folderPicker().(interface{ Available() error }); ok {
		if err := checker.Available(); err != nil {
			pickerCheck.State = diagnosticWarning
			pickerCheck.Detail = "没有可用的图形目录选择器，可继续手动输入绝对路径"
			if runtime.GOOS == "linux" {
				pickerCheck.Command = "sudo apt install zenity"
			}
		}
	}
	checks = append(checks, pickerCheck)

	state, _ := s.loadState()
	sources := diagnosticSources{
		FeishuConnected: feishuStatusValue.Connected,
		GitRoots:        len(state.GitRoots),
		DocumentRoots:   len(state.DocRoots),
	}
	sourceCheck := diagnosticCheck{
		ID:     "sources",
		Label:  "数据源授权",
		State:  diagnosticReady,
		Detail: fmt.Sprintf("飞书 %s · Git %d 个仓库 · 文档 %d 个目录", connectedLabel(sources.FeishuConnected), sources.GitRoots, sources.DocumentRoots),
	}
	if !sources.FeishuConnected && sources.GitRoots == 0 && sources.DocumentRoots == 0 {
		sourceCheck.State = diagnosticWarning
		sourceCheck.Detail = "尚未连接任何数据源，可以从任意一项开始"
	}
	checks = append(checks, sourceCheck)

	return diagnosticsResponse{
		Platform: runtime.GOOS,
		Address:  s.companionAddress(),
		Checks:   checks,
		Sources:  sources,
	}
}

func (s *server) versionCheck(ctx context.Context, id, label, command string, args []string, missingDetail, fixCommand string, minimumMajor, minimumMinor int) diagnosticCheck {
	check := diagnosticCheck{ID: id, Label: label, State: diagnosticError, Detail: missingDetail, Command: fixCommand}
	commandCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	output, err := s.processRunner().Run(commandCtx, command, args...)
	if err != nil {
		return check
	}
	version := firstOutputLine(output)
	if version == "" {
		version = "已安装"
	}
	if minimumMajor > 0 {
		major, minor, ok := semanticVersion(version)
		if !ok {
			check.Detail = fmt.Sprintf("检测到 %s，但无法确认是否满足最低版本 %d.%d", version, minimumMajor, minimumMinor)
			return check
		}
		if major < minimumMajor || (major == minimumMajor && minor < minimumMinor) {
			check.Detail = fmt.Sprintf("检测到 %s，需要 %d.%d 或更高版本", version, minimumMajor, minimumMinor)
			return check
		}
	}
	check.State = diagnosticReady
	check.Detail = version
	check.Command = ""
	return check
}

var semanticVersionPattern = regexp.MustCompile(`(?:v|go)?([0-9]+)\.([0-9]+)(?:\.[0-9]+)?`)

func semanticVersion(value string) (int, int, bool) {
	match := semanticVersionPattern.FindStringSubmatch(value)
	if len(match) != 3 {
		return 0, 0, false
	}
	major, majorErr := strconv.Atoi(match[1])
	minor, minorErr := strconv.Atoi(match[2])
	return major, minor, majorErr == nil && minorErr == nil
}

func (s *server) companionAddress() string {
	if strings.TrimSpace(s.address) != "" {
		return s.address
	}
	return defaultAddress
}

func firstOutputLine(output []byte) string {
	line := strings.TrimSpace(string(output))
	if index := strings.IndexByte(line, '\n'); index >= 0 {
		line = line[:index]
	}
	if len(line) > 120 {
		return line[:120]
	}
	return line
}

func connectedLabel(connected bool) string {
	if connected {
		return "已连接"
	}
	return "未连接"
}

func folderPickerLabel(goos string) string {
	switch goos {
	case "darwin":
		return "macOS 系统目录选择器可用"
	case "windows":
		return "Windows PowerShell 目录选择器可用"
	case "linux":
		return "Linux zenity 目录选择器可用"
	default:
		return "图形目录选择器可用"
	}
}

func feishuLoginCommand() string {
	return `lark-cli auth login --scope "calendar:calendar.event:read,task:task:read,vc:meeting.search:read,vc:meeting:readonly,vc:note:read"`
}
