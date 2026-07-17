"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type SectionId = "completed" | "output" | "collaboration" | "blocker" | "next";
type Confidence = "high" | "medium" | "low";
type ManualField = "content" | "section" | "included" | "accepted";
type AppStage = "idle" | "collecting" | "review" | "confirmed";
type SourceState = "disconnected" | "checking" | "connected" | "reading" | "read" | "previewing" | "previewed" | "error";

type Evidence = { source: string; text: string };
type ReportItem = {
  id: string;
  section: SectionId;
  title: string;
  detail?: string;
  confidence: Confidence;
  evidence: Evidence[];
  included: boolean;
  manualFields?: ManualField[];
  preserved?: boolean;
};
type CandidateItem = ReportItem & { reason: string };
type Source = {
  id: string;
  name: string;
  detail: string;
  permissions: string[];
  boundary: string;
  state: SourceState;
};
type FeishuStatus = {
  authenticated: boolean;
  connected: boolean;
  userName?: string;
  missingScopes?: string[];
};
type LocalSourceId = "git" | "docs";
type LocalSourceStatus = {
  connected: boolean;
  roots: string[];
};
type DiagnosticState = "ready" | "warning" | "error";
type DiagnosticCheck = {
  id: string;
  label: string;
  state: DiagnosticState;
  detail: string;
  command?: string;
};
type SystemDiagnostics = {
  platform: string;
  address: string;
  checks: DiagnosticCheck[];
  sources: {
    feishuConnected: boolean;
    gitRoots: number;
    documentRoots: number;
  };
};
type FeishuToday = {
  date: string;
  calendar: Array<{ id: string; summary: string; start: string; end: string; rsvp?: string }>;
  tasks: Array<{ id: string; summary: string; due?: string }>;
  meetings: Array<{
    id: string;
    topic: string;
    start: string;
    end: string;
    durationSeconds: number;
    noteExists: boolean;
    noteReadable: boolean;
  }>;
};
type ActivityReadError = { root: string; message: string };
type GitCommitActivity = {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  committedAt: string;
  files: number;
  insertions: number;
  deletions: number;
};
type GitRepositoryActivity = {
  root: string;
  name: string;
  branch: string;
  commits: GitCommitActivity[];
  changedFiles: string[];
  worktreeInsertions: number;
  worktreeDeletions: number;
};
type GitToday = {
  date: string;
  repositories: GitRepositoryActivity[];
  errors: ActivityReadError[];
};
type DocsToday = {
  date: string;
  documents: Array<{
    root: string;
    path: string;
    title: string;
    extension: string;
    modifiedAt: string;
  }>;
  errors: ActivityReadError[];
};
type ReadResult<T> = { data: T; error?: never } | { data?: never; error: Error };
type StoredDraft = {
  stage: AppStage;
  items: ReportItem[];
  candidates: CandidateItem[];
  suppressedItemIds?: string[];
  savedAt?: string;
};
type DraftHistoryEntry = {
  dateKey: string;
  stage: AppStage;
  itemCount: number;
  savedAt?: string;
};

const companionBaseUrl = "http://localhost:17619";
const draftStoragePrefix = "today-did:v2:";
const draftRetentionDays = 30;

async function readCompanion<T>(path: string): Promise<T> {
  const response = await fetch(`${companionBaseUrl}${path}`);
  const payload = await response.json() as T & { error?: { message?: string } };
  if (!response.ok) throw new Error(payload.error?.message ?? "读取本地数据失败");
  return payload;
}

async function settleRead<T>(promise: Promise<T>): Promise<ReadResult<T>> {
  try {
    return { data: await promise };
  } catch (error) {
    return { error: error as Error };
  }
}

const sections: Array<{ id: SectionId; label: string; note: string }> = [
  { id: "completed", label: "今天完成", note: "有明确完成证据的事项" },
  { id: "output", label: "关键产出", note: "今天留下的代码、文档和方案" },
  { id: "collaboration", label: "会议与协作", note: "真实参与并可核验的协作" },
  { id: "blocker", label: "问题与阻塞", note: "只记录明确出现的阻塞" },
  { id: "next", label: "明天继续", note: "未完成工作与明确待办" },
];

const baseSources: Source[] = [
  {
    id: "feishu",
    name: "飞书",
    detail: "日历、任务与参会记录",
    permissions: ["会议标题、时间与本人参会情况", "今天完成、新增、延期和阻塞的任务", "存在纪要时，只提取明确决策与待办"],
    boundary: "不读取私聊、群聊正文、邮件或联系人通讯录。",
    state: "disconnected",
  },
  {
    id: "git",
    name: "Git",
    detail: "你主动添加的工作目录",
    permissions: ["今天的 commit、分支和未提交 Diff", "变更文件名与增删行统计", "已关联仓库的 PR 标题与状态"],
    boundary: "不扫描整台电脑，只读取你逐个添加的工作目录。",
    state: "disconnected",
  },
  {
    id: "docs",
    name: "工作文档",
    detail: "白名单文档与文件夹",
    permissions: ["今天创建或修改的文档标题", "文档修改时间与所属白名单", "判断产出时再次询问正文权限"],
    boundary: "默认不读取完整正文，也不会访问白名单之外的文件。",
    state: "disconnected",
  },
];

const sampleItems: ReportItem[] = [
  {
    id: "scope",
    section: "completed",
    title: "确定“今天干了啥”第一版的数据边界",
    detail: "数据源确定为飞书日历、任务、Git 和工作文档，暂不读取聊天、邮件、浏览器和屏幕。",
    confidence: "high",
    evidence: [
      { source: "飞书任务", text: "“确定第一版数据边界”于 10:45 标记完成" },
      { source: "飞书会议", text: "日报工具周会形成对应决策" },
      { source: "工作文档", text: "《活动事件模型》今天有有效正文修改" },
    ],
    included: true,
  },
  {
    id: "event-model",
    section: "output",
    title: "完成活动事件模型初稿",
    detail: "定义原始活动事件、工作总结项、可信度与去重规则。",
    confidence: "high",
    evidence: [
      { source: "工作文档", text: "《活动事件模型》正文增加约 1200 字" },
      { source: "Git", text: "提交“增加事件标准化逻辑”，修改 3 个文件" },
    ],
    included: true,
  },
  {
    id: "weekly-meeting",
    section: "collaboration",
    title: "参加“日报工具周会”，持续 48 分钟",
    detail: "确定第一版接入日历、任务、Git 和文档，并产生“完善活动事件模型”的后续待办。",
    confidence: "high",
    evidence: [
      { source: "飞书日历", text: "09:30 预约“日报工具周会”" },
      { source: "飞书会议", text: "09:32–10:20 存在本人参会记录" },
      { source: "会议记录", text: "逐字记录中存在明确决策和负责人" },
    ],
    included: true,
  },
  {
    id: "quick-sync",
    section: "collaboration",
    title: "与小王进行 18 分钟临时沟通",
    detail: "存在真实参会记录，但没有可用纪要，因此不推断讨论结论。",
    confidence: "medium",
    evidence: [{ source: "飞书会议", text: "13:30–13:48 即时会议参会记录" }],
    included: true,
  },
  {
    id: "finish-model",
    section: "next",
    title: "继续完善活动事件模型",
    detail: "补齐技术实现所需的事件字段与来源适配规则。",
    confidence: "high",
    evidence: [{ source: "会议待办", text: "周会待办已明确负责人和后续动作" }],
    included: true,
  },
  {
    id: "uncommitted",
    section: "next",
    title: "继续处理尚未提交的 4 个文件修改",
    detail: "工作区存在有效改动，但没有完成或提交证据。",
    confidence: "medium",
    evidence: [{ source: "Git", text: "14:20 检测到 4 个文件的未提交 Diff" }],
    included: true,
  },
];

const sampleCandidates: CandidateItem[] = [
  {
    id: "candidate-meeting",
    section: "collaboration",
    title: "可能参加了“数据同步会”",
    detail: "日历存在预约，但没有发现实际参会记录。",
    confidence: "low",
    evidence: [{ source: "飞书日历", text: "15:00 存在“数据同步会”预约" }],
    included: false,
    reason: "预约不等于实际参加",
  },
  {
    id: "candidate-task",
    section: "blocker",
    title: "“接入聊天消息”可能存在延期",
    detail: "任务已经逾期，但没有明确记录阻塞原因。",
    confidence: "low",
    evidence: [{ source: "飞书任务", text: "截止时间已过，任务仍未完成" }],
    included: false,
    reason: "逾期不等于被阻塞",
  },
  {
    id: "candidate-doc",
    section: "output",
    title: "可能更新了《周报》",
    detail: "文档修改时间发生变化，但正文没有有效差异。",
    confidence: "low",
    evidence: [{ source: "工作文档", text: "17:10 修改时间更新，正文摘要未变化" }],
    included: false,
    reason: "缺少真实内容变化",
  },
];

const confidenceLabels: Record<Confidence, string> = {
  high: "高可信",
  medium: "请确认",
  low: "低可信",
};
const stateLabels: Record<SourceState, string> = {
  disconnected: "未连接",
  checking: "检查中",
  connected: "已连接",
  reading: "读取中",
  read: "读取完成",
  previewing: "示例读取中",
  previewed: "示例数据",
  error: "连接失败",
};
const delay = (duration: number) => new Promise((resolve) => window.setTimeout(resolve, duration));

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function displayDate(date = new Date()) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(date);
}

function dateFromKey(dateKey: string) {
  return new Date(`${dateKey}T12:00:00`);
}

function displayDateKey(dateKey: string) {
  return displayDate(dateFromKey(dateKey));
}

function displayHistoryDate(dateKey: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(dateFromKey(dateKey));
}

function parseStoredDraft(raw: string): StoredDraft | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredDraft>;
    if (!Array.isArray(parsed.items) || !Array.isArray(parsed.candidates)) return null;
    if (parsed.stage !== "review" && parsed.stage !== "confirmed") return null;
    return parsed as StoredDraft;
  } catch {
    return null;
  }
}

function cleanupDraftHistory(storage: Storage, now = new Date()) {
  const cutoff = new Date(now);
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - (draftRetentionDays - 1));
  const removals: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(draftStoragePrefix)) continue;
    const dateKey = key.slice(draftStoragePrefix.length);
    const date = dateFromKey(dateKey);
    if (Number.isNaN(date.getTime()) || date < cutoff) removals.push(key);
  }
  removals.forEach((key) => storage.removeItem(key));
}

function listDraftHistory(storage: Storage): DraftHistoryEntry[] {
  const entries: DraftHistoryEntry[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(draftStoragePrefix)) continue;
    const dateKey = key.slice(draftStoragePrefix.length);
    if (Number.isNaN(dateFromKey(dateKey).getTime())) continue;
    const draft = parseStoredDraft(storage.getItem(key) ?? "");
    if (!draft) continue;
    entries.push({
      dateKey,
      stage: draft.stage,
      itemCount: draft.items.filter((item) => item.included).length,
      savedAt: draft.savedAt,
    });
  }
  return entries.sort((left, right) => right.dateKey.localeCompare(left.dateKey));
}

function withManualField<T extends ReportItem>(item: T, field: ManualField): T {
  const manualFields = item.manualFields?.includes(field)
    ? item.manualFields
    : [...(item.manualFields ?? []), field];
  return { ...item, manualFields, preserved: false };
}

function mergeManualItem(fresh: ReportItem, existing: ReportItem): ReportItem {
  const manualFields = existing.manualFields ?? [];
  const keepsContent = manualFields.includes("content");
  const keepsSection = manualFields.includes("section");
  const keepsIncluded = manualFields.includes("included") || manualFields.includes("accepted");
  return {
    ...fresh,
    title: keepsContent ? existing.title : fresh.title,
    detail: keepsContent ? existing.detail : fresh.detail,
    section: keepsSection ? existing.section : fresh.section,
    included: keepsIncluded ? existing.included : fresh.included,
    confidence: keepsContent || manualFields.includes("accepted") ? "high" : fresh.confidence,
    manualFields,
    preserved: false,
  };
}

function mergeRegeneratedReport(
  currentItems: ReportItem[],
  freshItems: ReportItem[],
  freshCandidates: CandidateItem[],
  suppressedItemIds: string[],
) {
  const suppressed = new Set(suppressedItemIds);
  const manuallyChanged = new Map(
    currentItems
      .filter((item) => (item.manualFields?.length ?? 0) > 0)
      .map((item) => [item.id, item]),
  );
  const items: ReportItem[] = [];
  const candidates: CandidateItem[] = [];
  const refreshedIds = new Set<string>();
  let preservedCount = 0;

  for (const fresh of freshItems) {
    if (suppressed.has(fresh.id)) continue;
    const existing = manuallyChanged.get(fresh.id);
    items.push(existing ? mergeManualItem(fresh, existing) : fresh);
    if (existing) preservedCount++;
    refreshedIds.add(fresh.id);
  }

  for (const fresh of freshCandidates) {
    if (suppressed.has(fresh.id)) continue;
    const existing = manuallyChanged.get(fresh.id);
    if (existing?.manualFields?.includes("accepted")) {
      items.push(mergeManualItem({ ...fresh, included: true }, existing));
      preservedCount++;
      refreshedIds.add(fresh.id);
    } else {
      candidates.push(fresh);
    }
  }

  for (const existing of manuallyChanged.values()) {
    if (suppressed.has(existing.id) || refreshedIds.has(existing.id)) continue;
    items.push({ ...existing, preserved: true });
    preservedCount++;
  }

  return { items, candidates, preservedCount };
}

function overviewTopic(title: string) {
  return title
    .replace(/^(完成|提交)/, "")
    .replace(/[。.]$/, "")
    .trim();
}

function buildDayOverview(items: ReportItem[]) {
  const included = items.filter((item) => item.included);
  const primaryTopics = included
    .filter((item) => item.section === "output" || item.section === "completed")
    .map((item) => overviewTopic(item.title))
    .filter((topic, index, topics) => topic && topics.indexOf(topic) === index)
    .slice(0, 3);
  const collaboration = included.find((item) => item.section === "collaboration");

  if (primaryTopics.length > 0) {
    const collaborationText = collaboration && primaryTopics.length < 3 ? `，并${collaboration.title.replace(/[。.]$/, "")}` : "";
    return `今天主要推进了${primaryTopics.join("、")}${collaborationText}。`;
  }
  if (collaboration) {
    return `今天主要参与了${collaboration.title.replace(/^参加/, "").replace(/[。.]$/, "")}。`;
  }
  const nextTopics = included
    .filter((item) => item.section === "next")
    .map((item) => overviewTopic(item.title).replace(/^继续处理/, ""))
    .slice(0, 3);
  if (nextTopics.length > 0) {
    return `今天主要梳理并继续推进了${nextTopics.join("、")}。`;
  }
  return "今天暂时没有足够证据生成一句话总览。";
}

function reportToText(items: ReportItem[], dateKey: string) {
  const lines = [`Today, Done. · ${displayDateKey(dateKey)}`, buildDayOverview(items), ""];
  for (const section of sections) {
    const sectionItems = items.filter((item) => item.section === section.id && item.included);
    lines.push(section.label);
    if (sectionItems.length === 0) {
      lines.push(section.id === "blocker" ? "- 今天没有发现明确阻塞。" : "- 暂无");
    } else {
      sectionItems.forEach((item) => {
        lines.push(`- ${item.title}`);
        if (item.detail) lines.push(`  ${item.detail}`);
      });
    }
    lines.push("");
  }
  return lines.join("\n").trim();
}

function formatFeishuTime(value?: string) {
  if (!value) return "时间未设置";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间未设置";
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

function formatMeetingDuration(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder === 0 ? `${hours} 小时` : `${hours} 小时 ${remainder} 分钟`;
}

function sameMeetingWindow(event: FeishuToday["calendar"][number], meeting: FeishuToday["meetings"][number]) {
  const normalizeTitle = (value: string) => value.trim().replace(/\s+/g, "").toLocaleLowerCase("zh-CN");
  if (normalizeTitle(event.summary) !== normalizeTitle(meeting.topic)) return false;
  const eventStart = new Date(event.start).getTime();
  const eventEnd = new Date(event.end).getTime();
  const meetingStart = new Date(meeting.start).getTime();
  const meetingEnd = new Date(meeting.end).getTime();
  if ([eventStart, eventEnd, meetingStart, meetingEnd].some(Number.isNaN)) return false;
  return Math.max(eventStart, meetingStart) <= Math.min(eventEnd, meetingEnd);
}

function reportFromFeishu(data: FeishuToday) {
  const taskItems: ReportItem[] = data.tasks.map((task) => ({
    id: `feishu-task-${task.id}`,
    section: "next",
    title: `继续处理“${task.summary}”`,
    detail: task.due ? `飞书任务仍未完成，截止时间为 ${new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(task.due))}。` : "飞书任务仍未完成，暂未设置截止时间。",
    confidence: "high",
    evidence: [{ source: "飞书任务", text: `任务“${task.summary}”当前仍未完成` }],
    included: true,
  }));

  const meetings = data.meetings ?? [];
  const meetingItems: ReportItem[] = meetings.map((meeting) => {
    const duration = formatMeetingDuration(meeting.durationSeconds);
    const noteDetail = meeting.noteReadable
      ? "发现可读取的会议纪要；当前仅用它证明会议产物存在，不直接搬运 AI 总结。"
      : meeting.noteExists
        ? "会议存在纪要，但当前账号无法读取纪要内容。"
        : "未发现可用会议纪要，因此不推断讨论结论。";
    const evidence: Evidence[] = [
      { source: "飞书会议", text: `${formatFeishuTime(meeting.start)}–${formatFeishuTime(meeting.end)} 存在本人实际参会记录，累计 ${duration}` },
    ];
    if (meeting.noteReadable) evidence.push({ source: "会议纪要", text: `会议“${meeting.topic}”存在当前账号可读取的纪要产物` });
    return {
      id: `feishu-meeting-${meeting.id}`,
      section: "collaboration",
      title: `参加“${meeting.topic}”，持续 ${duration}`,
      detail: noteDetail,
      confidence: "high",
      evidence,
      included: true,
    };
  });

  const calendarCandidates: CandidateItem[] = data.calendar
    .filter((event) => !meetings.some((meeting) => sameMeetingWindow(event, meeting)))
    .map((event) => ({
    id: `feishu-calendar-${event.id}`,
    section: "collaboration",
    title: `可能参加了“${event.summary}”`,
    detail: `${formatFeishuTime(event.start)}–${formatFeishuTime(event.end)} 存在日历预约；尚未接入实际参会记录，因此不推断会议结论。`,
    confidence: "low",
    evidence: [{ source: "飞书日历", text: `日历中存在“${event.summary}”预约` }],
    included: false,
    reason: "日历预约不等于实际参加",
  }));

  return { realItems: [...meetingItems, ...taskItems], calendarCandidates };
}

function gitStats(files: number, insertions: number, deletions: number) {
  const fileText = `${files} 个文件`;
  if (insertions === 0 && deletions === 0) return fileText;
  return `${fileText}，+${insertions} / -${deletions}`;
}

const commitMergeWindow = 4 * 60 * 60 * 1000;
const commitStopWords = new Set([
  "add", "build", "change", "create", "evidence", "feature", "fix", "flow", "implement", "local",
  "read", "real", "source", "support", "the", "today", "tool", "update", "with",
]);

type GitCommitGroup = {
  commits: GitCommitActivity[];
  tokens: Set<string>;
  latestAt: number;
};

function commitTokens(subject: string) {
  const normalized = subject.toLocaleLowerCase("zh-CN")
    .replace(/\b(authori[sz]ation|permissions?|auth)\b/g, " access ")
    .replace(/\b(documents?|docs?)\b/g, " docs ")
    .replace(/\b(lark|feishu)\b/g, " feishu ");
  return new Set(normalized
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 1 && !commitStopWords.has(token)));
}

function groupRelatedCommits(commits: GitCommitActivity[]) {
  const groups: GitCommitGroup[] = [];
  const ordered = [...commits].sort((left, right) => Date.parse(left.committedAt) - Date.parse(right.committedAt));
  for (const commit of ordered) {
    const tokens = commitTokens(commit.subject);
    const committedAt = Date.parse(commit.committedAt);
    let selected: GitCommitGroup | null = null;
    let bestScore = 0;
    for (const group of groups) {
      if (!Number.isFinite(committedAt) || committedAt - group.latestAt > commitMergeWindow) continue;
      const sharedTokens = [...tokens].filter((token) => group.tokens.has(token)).length;
      if (sharedTokens > bestScore) {
        selected = group;
        bestScore = sharedTokens;
      }
    }
    if (!selected || bestScore === 0) {
      groups.push({ commits: [commit], tokens, latestAt: committedAt });
      continue;
    }
    selected.commits.push(commit);
    tokens.forEach((token) => selected.tokens.add(token));
    selected.latestAt = Math.max(selected.latestAt, committedAt);
  }
  return groups.sort((left, right) => right.latestAt - left.latestAt);
}

function commitTheme(group: GitCommitGroup, repositoryName: string) {
  if (group.tokens.has("feishu")) return "飞书能力";
  if (group.tokens.has("git") && group.tokens.has("docs")) return "Git 与工作文档";
  if (group.tokens.has("access")) return "数据源授权";
  if (group.tokens.has("summary") || group.tokens.has("prototype")) return "日报原型";
  return `${repositoryName} 相关功能`;
}

function reportFromGit(data: GitToday) {
  const realItems: ReportItem[] = [];
  let commitCount = 0;
  let groupCount = 0;
  for (const repository of data.repositories) {
    const groups = groupRelatedCommits(repository.commits);
    commitCount += repository.commits.length;
    groupCount += groups.length;
    for (const group of groups) {
      const files = group.commits.reduce((total, commit) => total + commit.files, 0);
      const insertions = group.commits.reduce((total, commit) => total + commit.insertions, 0);
      const deletions = group.commits.reduce((total, commit) => total + commit.deletions, 0);
      const anchorCommit = group.commits[0];
      const latestCommit = group.commits[group.commits.length - 1];
      const subjects = group.commits.map((commit) => commit.subject).join("；");
      const evidence: Evidence[] = group.commits.map((commit) => ({
        source: `Git commit ${commit.shortHash}`,
        text: `${formatFeishuTime(commit.committedAt)} · ${commit.subject} · ${commit.author}`,
      }));
      evidence.push({ source: "累计 Git diff", text: gitStats(files, insertions, deletions) });
      realItems.push({
        id: `git-group-${anchorCommit.hash}`,
        section: "output",
        title: group.commits.length === 1 ? `提交“${latestCommit.subject}”` : `完成“${commitTheme(group, repository.name)}”相关开发（${group.commits.length} 次提交）`,
        detail: `${repository.name} · ${repository.branch} 分支 · ${gitStats(files, insertions, deletions)}${group.commits.length > 1 ? `。包含：${subjects}` : ""}`,
        confidence: "high",
        evidence,
        included: true,
      });
    }
    if (repository.changedFiles.length > 0) {
      const shownFiles = repository.changedFiles.slice(0, 5).join("、");
      const remaining = repository.changedFiles.length - 5;
      realItems.push({
        id: `git-worktree-${repository.root}`,
        section: "next",
        title: `继续处理 ${repository.name} 中尚未提交的 ${repository.changedFiles.length} 个文件`,
        detail: `${repository.branch} 分支仍有工作区修改，尚无完成证据。`,
        confidence: "medium",
        evidence: [
          { source: "Git 工作区", text: `${shownFiles}${remaining > 0 ? ` 等 ${repository.changedFiles.length} 个文件` : ""}` },
          { source: "Git diff", text: gitStats(repository.changedFiles.length, repository.worktreeInsertions, repository.worktreeDeletions) },
        ],
        included: true,
      });
    }
  }
  return { realItems, commitCount, groupCount };
}

function candidatesFromDocs(data: DocsToday) {
  return data.documents.map<CandidateItem>((document) => ({
    id: `docs-${document.root}-${document.path}`,
    section: "output",
    title: `可能更新了《${document.title}》`,
    detail: `${formatFeishuTime(document.modifiedAt)} 修改了 ${document.path}；当前只读取了文件元数据。`,
    confidence: "low",
    evidence: [{ source: "工作文档", text: `${document.path} 的修改时间为 ${formatFeishuTime(document.modifiedAt)}` }],
    included: false,
    reason: "只有修改时间，尚未读取正文差异",
  }));
}

export default function Home() {
  const todayDateKey = localDateKey();
  const [stage, setStage] = useState<AppStage>("idle");
  const [sources, setSources] = useState<Source[]>(baseSources);
  const [items, setItems] = useState<ReportItem[]>([]);
  const [candidates, setCandidates] = useState<CandidateItem[]>([]);
  const [suppressedItemIds, setSuppressedItemIds] = useState<string[]>([]);
  const [expandedEvidence, setExpandedEvidence] = useState<string[]>([]);
  const [candidateOpen, setCandidateOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [editingDetail, setEditingDetail] = useState("");
  const [toast, setToast] = useState("");
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [feishuStatus, setFeishuStatus] = useState<FeishuStatus | null>(null);
  const [gitStatus, setGitStatus] = useState<LocalSourceStatus | null>(null);
  const [docsStatus, setDocsStatus] = useState<LocalSourceStatus | null>(null);
  const [pathInputs, setPathInputs] = useState<Record<LocalSourceId, string>>({ git: "", docs: "" });
  const [helperAvailable, setHelperAvailable] = useState(false);
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [diagnostics, setDiagnostics] = useState<SystemDiagnostics | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(true);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [selectedDateKey, setSelectedDateKey] = useState(todayDateKey);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<DraftHistoryEntry[]>([]);
  const skipDraftPersist = useRef<string | null>(null);
  const storageKey = `${draftStoragePrefix}${selectedDateKey}`;
  const viewingToday = selectedDateKey === todayDateKey;
  const activeSource = baseSources.find((source) => source.id === activeSourceId) ?? null;
  const activeLocalSourceId = activeSourceId === "git" || activeSourceId === "docs" ? activeSourceId : null;
  const activeLocalStatus = activeLocalSourceId === "git" ? gitStatus : activeLocalSourceId === "docs" ? docsStatus : null;

  useEffect(() => {
    skipDraftPersist.current = storageKey;
    const timeout = window.setTimeout(() => {
      cleanupDraftHistory(window.localStorage);
      const saved = window.localStorage.getItem(storageKey);
      const parsed = saved ? parseStoredDraft(saved) : null;
      setExpandedEvidence([]);
      setCandidateOpen(false);
      setEditingId(null);
      if (parsed) {
        setStage(parsed.stage === "confirmed" ? "confirmed" : "review");
        setItems(parsed.items);
        setCandidates(parsed.candidates);
        setSuppressedItemIds(parsed.suppressedItemIds ?? []);
      } else {
        setStage("idle");
        setItems([]);
        setCandidates([]);
        setSuppressedItemIds([]);
      }
      if (saved && !parsed) {
        window.localStorage.removeItem(storageKey);
      }
      setHistoryEntries(listDraftHistory(window.localStorage));
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [storageKey]);

  useEffect(() => {
    if (skipDraftPersist.current === storageKey) {
      skipDraftPersist.current = null;
      return;
    }
    if (stage !== "review" && stage !== "confirmed") return;
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({ stage, items, candidates, suppressedItemIds, savedAt: new Date().toISOString() }),
    );
    const timeout = window.setTimeout(() => {
      setHistoryEntries(listDraftHistory(window.localStorage));
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [stage, items, candidates, suppressedItemIds, storageKey]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 3200);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    if (!activeSourceId) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setActiveSourceId(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [activeSourceId]);

  useEffect(() => {
    if (!historyOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHistoryOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [historyOpen]);

  useEffect(() => {
    const controller = new AbortController();
    async function loadSourceStatuses() {
      try {
        const [feishuResponse, gitResponse, docsResponse] = await Promise.all([
          fetch(`${companionBaseUrl}/api/feishu/status`, { signal: controller.signal }),
          fetch(`${companionBaseUrl}/api/git/status`, { signal: controller.signal }),
          fetch(`${companionBaseUrl}/api/docs/status`, { signal: controller.signal }),
        ]);
        if (!gitResponse.ok || !docsResponse.ok) throw new Error("status failed");
        const [feishu, git, docs] = await Promise.all([
          feishuResponse.ok ? feishuResponse.json() as Promise<FeishuStatus> : Promise.resolve(null),
          gitResponse.json() as Promise<LocalSourceStatus>,
          docsResponse.json() as Promise<LocalSourceStatus>,
        ]);
        setHelperAvailable(true);
        setFeishuStatus(feishu);
        setGitStatus(git);
        setDocsStatus(docs);
        setSources((current) => current.map((source) => ({
          ...source,
          state: source.id === "feishu"
            ? (feishu?.connected ? "connected" : feishu ? "disconnected" : "error")
            : source.id === "git"
              ? (git.connected ? "connected" : "disconnected")
              : (docs.connected ? "connected" : "disconnected"),
        })));
        try {
          const result = await readCompanion<SystemDiagnostics>("/api/system/diagnostics");
          if (controller.signal.aborted) return;
          setDiagnostics(result);
          if (result.checks.some((check) => check.state !== "ready")) setDiagnosticsOpen(true);
        } catch {
          if (!controller.signal.aborted) setDiagnosticsOpen(true);
        } finally {
          if (!controller.signal.aborted) setDiagnosticsLoading(false);
        }
      } catch (error) {
        if ((error as Error).name !== "AbortError") {
          setHelperAvailable(false);
          setDiagnosticsLoading(false);
          setFeishuStatus(null);
          setGitStatus(null);
          setDocsStatus(null);
          setDiagnostics(null);
          setDiagnosticsOpen(true);
        }
      }
    }
    void loadSourceStatuses();
    return () => controller.abort();
  }, []);

  const includedCount = useMemo(() => items.filter((item) => item.included).length, [items]);
  const dayOverview = useMemo(() => buildDayOverview(items), [items]);
  const connectionCount = useMemo(() => sources.filter((source) => source.state === "connected" || source.state === "read").length, [sources]);
  const canGenerateReport = connectionCount > 0;
  const diagnosticReadyCount = diagnostics?.checks.filter((check) => check.state === "ready").length ?? 0;

  async function refreshDiagnostics(showToast = false) {
    setDiagnosticsLoading(true);
    try {
      const result = await readCompanion<SystemDiagnostics>("/api/system/diagnostics");
      setHelperAvailable(true);
      setDiagnostics(result);
      if (result.checks.some((check) => check.state !== "ready")) setDiagnosticsOpen(true);
      if (showToast) setToast("环境自检已更新");
    } catch {
      setHelperAvailable(false);
      setDiagnostics(null);
      setDiagnosticsOpen(true);
      if (showToast) setToast("本地数据助手未启动，请先运行 npm run dev:all");
    } finally {
      setDiagnosticsLoading(false);
    }
  }

  async function copyDiagnosticCommand(command: string) {
    try {
      await navigator.clipboard.writeText(command);
      setToast("修复命令已复制");
    } catch {
      setToast(`请手动执行：${command}`);
    }
  }

  function selectDraft(dateKey: string) {
    setSelectedDateKey(dateKey);
    setHistoryOpen(false);
    setToast(dateKey === todayDateKey ? "已返回今天" : `已打开 ${displayHistoryDate(dateKey)} 的日报`);
  }

  function deleteDraft(dateKey: string) {
    window.localStorage.removeItem(`${draftStoragePrefix}${dateKey}`);
    setHistoryEntries(listDraftHistory(window.localStorage));
    if (dateKey === selectedDateKey) {
      if (dateKey === todayDateKey) {
        skipDraftPersist.current = storageKey;
        setStage("idle");
        setItems([]);
        setCandidates([]);
        setSuppressedItemIds([]);
      } else {
        setSelectedDateKey(todayDateKey);
      }
    }
    setToast(`已删除 ${displayHistoryDate(dateKey)} 的本地草稿`);
  }

  async function previewSampleReport() {
    if (stage === "collecting") return;
    setStage("collecting");
    const previousSources = sources;
    setExpandedEvidence([]);
    setCandidateOpen(false);

    for (const source of baseSources) {
      setSources((current) => current.map((item) => item.id === source.id ? { ...item, state: "previewing" } : item));
      await delay(420);
      setSources((current) => current.map((item) => item.id === source.id ? { ...item, state: "previewed" } : item));
    }

    await delay(480);
    setSources(previousSources);
    setItems(sampleItems);
    setCandidates(sampleCandidates);
    setStage("review");
    setToast("示例草稿已生成；没有读取你的真实数据");
  }

  async function refreshFeishuStatus() {
    setConnectionBusy(true);
    setSources((current) => current.map((source) => source.id === "feishu" ? { ...source, state: "checking" } : source));
    try {
      const response = await fetch(`${companionBaseUrl}/api/feishu/status`);
      if (!response.ok) throw new Error("无法检查授权状态");
      const status = await response.json() as FeishuStatus;
      setHelperAvailable(true);
      setFeishuStatus(status);
      setSources((current) => current.map((source) => source.id === "feishu" ? { ...source, state: status.connected ? "connected" : "disconnected" } : source));
    } catch {
      setHelperAvailable(false);
      setFeishuStatus(null);
      setSources((current) => current.map((source) => source.id === "feishu" ? { ...source, state: "error" } : source));
      setToast("本地数据助手未启动");
    } finally {
      setConnectionBusy(false);
    }
  }

  async function connectFeishu() {
    setConnectionBusy(true);
    try {
      const response = await fetch(`${companionBaseUrl}/api/feishu/connect`, { method: "POST" });
      const payload = await response.json() as FeishuStatus & { error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? "连接飞书失败");
      setFeishuStatus(payload);
      setSources((current) => current.map((source) => source.id === "feishu" ? { ...source, state: "connected" } : source));
      setActiveSourceId(null);
      setToast(`飞书已连接${payload.userName ? ` · ${payload.userName}` : ""}`);
    } catch (error) {
      setToast((error as Error).message);
      await refreshFeishuStatus();
    } finally {
      setConnectionBusy(false);
    }
  }

  async function disconnectFeishu() {
    setConnectionBusy(true);
    try {
      const response = await fetch(`${companionBaseUrl}/api/feishu/disconnect`, { method: "POST" });
      if (!response.ok) throw new Error("断开连接失败");
      setFeishuStatus((current) => current ? { ...current, connected: false } : null);
      setSources((current) => current.map((source) => source.id === "feishu" ? { ...source, state: "disconnected" } : source));
      setActiveSourceId(null);
      setToast("已断开本工具与飞书的连接；飞书账号登录态未被注销");
    } catch (error) {
      setToast((error as Error).message);
    } finally {
      setConnectionBusy(false);
    }
  }

  function updateLocalSourceStatus(id: LocalSourceId, status: LocalSourceStatus) {
    if (id === "git") setGitStatus(status);
    else setDocsStatus(status);
    setSources((current) => current.map((source) => source.id === id ? {
      ...source,
      state: status.connected ? "connected" : "disconnected",
    } : source));
  }

  function getLocalSourceStatus(id: LocalSourceId) {
    return id === "git" ? gitStatus : docsStatus;
  }

  async function connectLocalSource(id: LocalSourceId, mode: "pick" | "manual") {
    const path = pathInputs[id].trim();
    if (mode === "manual" && !path) {
      setToast("请先输入文件夹的绝对路径");
      return;
    }
    setConnectionBusy(true);
    setSources((current) => current.map((source) => source.id === id ? { ...source, state: "checking" } : source));
    try {
      const response = await fetch(`${companionBaseUrl}/api/${id}/${mode === "pick" ? "pick" : "connect"}`, {
        method: "POST",
        headers: mode === "manual" ? { "Content-Type": "application/json" } : undefined,
        body: mode === "manual" ? JSON.stringify({ path }) : undefined,
      });
      const payload = await response.json() as LocalSourceStatus & { error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? "保存授权范围失败");
      updateLocalSourceStatus(id, payload);
      setPathInputs((current) => ({ ...current, [id]: "" }));
      setToast(id === "git" ? "你已经成功链接 Git 仓库" : "你已经成功链接工作文档文件夹");
    } catch (error) {
      const previous = getLocalSourceStatus(id);
      if (previous) updateLocalSourceStatus(id, previous);
      else setSources((current) => current.map((source) => source.id === id ? { ...source, state: "error" } : source));
      setToast((error as Error).message);
    } finally {
      setConnectionBusy(false);
    }
  }

  async function removeLocalRoot(id: LocalSourceId, path: string) {
    setConnectionBusy(true);
    try {
      const response = await fetch(`${companionBaseUrl}/api/${id}/remove`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      });
      const payload = await response.json() as LocalSourceStatus & { error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? "撤销授权失败");
      updateLocalSourceStatus(id, payload);
      setToast("已撤销该目录的授权");
    } catch (error) {
      setToast((error as Error).message);
    } finally {
      setConnectionBusy(false);
    }
  }

  async function disconnectLocalSource(id: LocalSourceId) {
    setConnectionBusy(true);
    try {
      const response = await fetch(`${companionBaseUrl}/api/${id}/disconnect`, { method: "POST" });
      const payload = await response.json() as LocalSourceStatus & { error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? "断开连接失败");
      updateLocalSourceStatus(id, payload);
      setToast(`已撤销全部${id === "git" ? " Git 仓库" : "工作文档"}授权`);
    } catch (error) {
      setToast((error as Error).message);
    } finally {
      setConnectionBusy(false);
    }
  }

  async function generateRealReport() {
    if (connectionCount === 0) {
      setActiveSourceId("feishu");
      return;
    }
    setStage("collecting");
    setExpandedEvidence([]);
    setCandidateOpen(false);
    const connected = {
      feishu: Boolean(feishuStatus?.connected),
      git: Boolean(gitStatus?.connected),
      docs: Boolean(docsStatus?.connected),
    };
    setSources((current) => current.map((source) => connected[source.id as keyof typeof connected] ? { ...source, state: "reading" } : source));
    try {
      const [feishuResult, gitResult, docsResult] = await Promise.all([
        connected.feishu ? settleRead(readCompanion<FeishuToday>("/api/feishu/today")) : Promise.resolve(null),
        connected.git ? settleRead(readCompanion<GitToday>("/api/git/today")) : Promise.resolve(null),
        connected.docs ? settleRead(readCompanion<DocsToday>("/api/docs/today")) : Promise.resolve(null),
      ]);
      const realItems: ReportItem[] = [];
      const realCandidates: CandidateItem[] = [];
      const failedSources: string[] = [];
      let successfulSources = 0;
      let gitCommitCount = 0;
      let gitGroupCount = 0;

      if (feishuResult?.data) {
        const { realItems: feishuItems, calendarCandidates } = reportFromFeishu(feishuResult.data);
        realItems.push(...feishuItems);
        realCandidates.push(...calendarCandidates);
        successfulSources++;
      } else if (feishuResult?.error) failedSources.push("飞书");
      if (gitResult?.data) {
        const gitReport = reportFromGit(gitResult.data);
        realItems.push(...gitReport.realItems);
        gitCommitCount = gitReport.commitCount;
        gitGroupCount = gitReport.groupCount;
        successfulSources++;
        if (gitResult.data.errors.length > 0) failedSources.push("部分 Git 仓库");
      } else if (gitResult?.error) failedSources.push("Git");
      if (docsResult?.data) {
        realCandidates.push(...candidatesFromDocs(docsResult.data));
        successfulSources++;
        if (docsResult.data.errors.length > 0) failedSources.push("部分文档目录");
      } else if (docsResult?.error) failedSources.push("工作文档");

      if (successfulSources === 0) throw new Error("已连接的数据源暂时都无法读取");
      const mergedReport = mergeRegeneratedReport(items, realItems, realCandidates, suppressedItemIds);
      setItems(mergedReport.items);
      setCandidates(mergedReport.candidates);
      setSources((current) => current.map((source) => {
        if (!connected[source.id as keyof typeof connected]) return source;
        const failed = source.id === "feishu" ? Boolean(feishuResult?.error) : source.id === "git" ? Boolean(gitResult?.error) : Boolean(docsResult?.error);
        return { ...source, state: failed ? "error" : "read" };
      }));
      setStage("review");
      const documentCount = docsResult?.data?.documents.length ?? 0;
      setToast(`已读取 ${successfulSources} 个数据源：${gitCommitCount} 个提交合并为 ${gitGroupCount} 项 Git 产出，${documentCount} 个文档活动${mergedReport.preservedCount ? `；保留 ${mergedReport.preservedCount} 项人工修改` : ""}${failedSources.length ? `；${failedSources.join("、")}读取不完整` : ""}`);
    } catch (error) {
      setSources((current) => current.map((source) => connected[source.id as keyof typeof connected] ? { ...source, state: "error" } : source));
      setStage("idle");
      setToast((error as Error).message);
    }
  }

  function toggleEvidence(id: string) {
    setExpandedEvidence((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  function toggleIncluded(id: string) {
    setItems((current) => current.map((item) => item.id === id
      ? withManualField({ ...item, included: !item.included }, "included")
      : item));
    setStage("review");
  }

  function beginEdit(item: ReportItem) {
    setEditingId(item.id);
    setEditingTitle(item.title);
    setEditingDetail(item.detail ?? "");
  }

  function saveEdit(id: string) {
    const title = editingTitle.trim();
    if (!title) return;
    setItems((current) => current.map((item) => item.id === id
      ? withManualField({
          ...item,
          title,
          detail: editingDetail.trim(),
          confidence: "high",
        }, "content")
      : item));
    setEditingId(null);
    setStage("review");
    setToast("修改已保存");
  }

  function moveItem(id: string, section: SectionId) {
    setItems((current) => current.map((item) => item.id === id
      ? withManualField({ ...item, section }, "section")
      : item));
    setStage("review");
  }

  function removeItem(id: string) {
    setItems((current) => current.filter((item) => item.id !== id));
    setSuppressedItemIds((current) => current.includes(id) ? current : [...current, id]);
    setEditingId(null);
    setStage("review");
    setToast("已从日报移除，原始证据仍然保留");
  }

  function includeCandidate(candidate: CandidateItem) {
    setItems((current) => [...current, withManualField({ ...candidate, included: true, confidence: "high" }, "accepted")]);
    setCandidates((current) => current.filter((item) => item.id !== candidate.id));
    setSuppressedItemIds((current) => current.filter((id) => id !== candidate.id));
    setStage("review");
    setToast("已加入日报，并标记为人工确认");
  }

  function ignoreCandidate(id: string) {
    setCandidates((current) => current.filter((item) => item.id !== id));
    setSuppressedItemIds((current) => current.includes(id) ? current : [...current, id]);
    setToast("已忽略；重新生成时不会再次出现");
  }

  async function confirmReport() {
    const text = reportToText(items, selectedDateKey);
    try {
      await navigator.clipboard.writeText(text);
      setToast("今日总结已保存并复制到剪贴板");
    } catch {
      setToast("今日总结已保存；浏览器未允许自动复制");
    }
    setStage("confirmed");
  }

  return (
    <main className="app-shell" id="main-content">
      <a className="skip-link" href="#report-content">跳到日报内容</a>

      <header className="topbar">
        <div className="brand-lockup">
          <span className="brand-dot" aria-hidden="true" />
          <span className="brand-name">Today, Done.</span>
        </div>
        <div className="history-control">
          <button className="date-label date-button" type="button" onClick={() => setHistoryOpen((current) => !current)} aria-expanded={historyOpen} aria-controls="draft-history-panel">
            <span>{displayDateKey(selectedDateKey)}</span>
            <small>{viewingToday ? "历史日报" : "正在查看历史"}</small>
          </button>
          {historyOpen ? (
            <section className="history-panel" id="draft-history-panel" aria-label="最近30天日报">
              <div className="history-heading">
                <div>
                  <strong>最近30天</strong>
                  <span>草稿只保存在当前设备</span>
                </div>
                {!viewingToday ? <button type="button" onClick={() => selectDraft(todayDateKey)}>返回今天</button> : null}
              </div>
              {historyEntries.length > 0 ? (
                <ul className="history-list">
                  {historyEntries.map((entry) => (
                    <li className={entry.dateKey === selectedDateKey ? "history-selected" : ""} key={entry.dateKey}>
                      <button className="history-open" type="button" onClick={() => selectDraft(entry.dateKey)}>
                        <strong>{displayHistoryDate(entry.dateKey)}</strong>
                        <span>{entry.itemCount} 项工作 · {entry.stage === "confirmed" ? "已确认" : "草稿"}</span>
                      </button>
                      <button className="history-delete" type="button" onClick={() => deleteDraft(entry.dateKey)} aria-label={`删除 ${displayHistoryDate(entry.dateKey)} 的日报`}>删除</button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="history-empty">还没有历史日报。生成并确认今天的总结后会出现在这里。</p>
              )}
            </section>
          ) : null}
        </div>
      </header>

      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="eyebrow">每天 30 秒，给工作收个尾</p>
          <h1 id="hero-title">别靠记忆写日报，<span>让证据替你回想。</span></h1>
          <p className="hero-description">
            汇总今天的飞书会议、任务、Git 和工作文档。每条结论都有来源，你只需要确认、微调，然后复制。
          </p>
        </div>
        <div className="hero-action">
          <button className="primary-button" type="button" onClick={!viewingToday ? () => selectDraft(todayDateKey) : canGenerateReport ? generateRealReport : () => setActiveSourceId("feishu")} disabled={stage === "collecting"}>
            {!viewingToday ? "返回今天" : stage === "collecting" ? "正在整理今天…" : canGenerateReport ? "生成今日总结" : connectionCount > 0 ? "继续连接数据源" : "连接数据源"}
          </button>
          <button className="secondary-button" type="button" onClick={!viewingToday ? () => setHistoryOpen(true) : previewSampleReport} disabled={stage === "collecting"}>
            {!viewingToday ? "查看其他日期" : stage === "collecting" ? "正在生成示例…" : stage === "idle" ? "查看示例总结" : "重新预览示例"}
          </button>
          <p className="privacy-note">{viewingToday ? `当前 ${connectionCount}/3 已连接 · 示例不会读取真实数据` : "历史日报不会重新读取数据源"}</p>
        </div>
      </section>

      <section className="source-strip" aria-label="数据源状态">
        {sources.map((source) => (
          <div className={`source-item source-${source.state}`} key={source.id}>
            <span className="source-summary">
              <span className="source-state" aria-hidden="true" />
              <span>
                <strong>{source.name}</strong>
                <small>{source.state === "disconnected" ? source.detail : stateLabels[source.state]}</small>
              </span>
            </span>
            <button type="button" onClick={() => setActiveSourceId(source.id)} aria-label={`查看${source.name}授权范围`}>
              {source.state === "connected" || source.state === "read" ? "管理" : "查看权限"}
            </button>
          </div>
        ))}
      </section>

      <section className="diagnostics-card" aria-labelledby="diagnostics-title">
        <button className="diagnostics-summary" type="button" onClick={() => setDiagnosticsOpen((current) => !current)} aria-expanded={diagnosticsOpen}>
          <span>
            <span className="diagnostics-kicker">首次使用自检</span>
            <strong id="diagnostics-title">运行环境</strong>
          </span>
          <span className={`diagnostics-badge ${helperAvailable && diagnostics && diagnosticReadyCount === diagnostics.checks.length ? "diagnostics-badge-ready" : ""}`}>
            {diagnosticsLoading ? "检测中" : !helperAvailable ? "助手未启动" : diagnostics ? `${diagnosticReadyCount}/${diagnostics.checks.length} 正常` : "等待检测"}
          </span>
          <span className="diagnostics-toggle" aria-hidden="true">{diagnosticsOpen ? "收起" : "查看"}</span>
        </button>
        {diagnosticsOpen ? (
          <div className="diagnostics-detail">
            <div className="diagnostics-toolbar">
              <p>{diagnostics ? `${diagnostics.platform} · ${diagnostics.address}` : "检查启动环境、授权和本地工具。"}</p>
              <button className="quiet-button" type="button" onClick={() => void refreshDiagnostics(true)} disabled={diagnosticsLoading}>
                {diagnosticsLoading ? "检测中…" : "重新检测"}
              </button>
            </div>
            {!helperAvailable ? (
              <div className="diagnostic-item diagnostic-error">
                <span className="diagnostic-state" aria-hidden="true" />
                <div>
                  <strong>本地数据助手未启动</strong>
                  <p>先启动网页和本地助手，再重新检测。</p>
                </div>
                <button type="button" onClick={() => void copyDiagnosticCommand("npm run dev:all")}>复制启动命令</button>
              </div>
            ) : diagnostics ? (
              <ul className="diagnostic-list">
                {diagnostics.checks.map((check) => (
                  <li className={`diagnostic-item diagnostic-${check.state}`} key={check.id}>
                    <span className="diagnostic-state" aria-hidden="true" />
                    <div>
                      <strong>{check.label}</strong>
                      <p>{check.detail}</p>
                    </div>
                    {check.command ? <button type="button" onClick={() => void copyDiagnosticCommand(check.command!)}>复制命令</button> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="diagnostics-empty">暂时无法读取自检结果，请重新检测。</p>
            )}
          </div>
        ) : null}
      </section>

      {stage === "idle" ? (
        <section className="empty-board permission-board" aria-labelledby="empty-title">
          <div className="paper-mark" aria-hidden="true">01</div>
          <div>
            <p className="eyebrow">先决定哪些事实可以被读取</p>
            <h2 id="empty-title">每个数据源，单独授权。</h2>
            <p>飞书、Git 和工作文档互不捆绑。你可以只连接其中一项，也可以随时撤销；未连接的数据不会出现在总结里。</p>
          </div>
          <ol className="mini-steps" aria-label="授权原则">
            <li><span>1</span>只读最小范围</li>
            <li><span>2</span>正文再次询问</li>
            <li><span>3</span>草稿不自动发送</li>
          </ol>
        </section>
      ) : stage === "collecting" ? (
        <section className="collecting-board" role="status" aria-live="polite">
          <div className="collecting-heading">
            <div>
              <p className="eyebrow">正在生成可靠草稿</p>
              <h2>先核验事实，再组织语言。</h2>
            </div>
            <span className="collecting-pulse" aria-hidden="true" />
          </div>
          <div className="progress-list">
            {sources.map((source) => (
              <div className="progress-row" key={source.id}>
                <span>{source.name}</span>
                <span className={`progress-status progress-${source.state}`}>{stateLabels[source.state]}</span>
              </div>
            ))}
            <div className="progress-row progress-summary">
              <span>生成日报</span>
              <span>{sources.some((source) => source.state === "reading" || source.state === "previewing") ? "整理中" : "等待中"}</span>
            </div>
          </div>
        </section>
      ) : (
        <section className="report-board" id="report-content" aria-labelledby="report-title">
          <div className="report-heading">
            <div>
              <p className="eyebrow">今日草稿</p>
              <h2 id="report-title">{includedCount} 项工作，等你最后确认</h2>
              <p className="day-overview"><span>一句话总览</span>{dayOverview}</p>
            </div>
            <span className={`report-state report-state-${stage}`}>{stage === "confirmed" ? "已确认" : "待确认"}</span>
          </div>

          <div className="report-sections">
            {sections.map((section) => {
              const sectionItems = items.filter((item) => item.section === section.id);
              return (
                <section className="report-section" key={section.id} aria-labelledby={`section-${section.id}`}>
                  <div className="section-heading">
                    <div>
                      <h3 id={`section-${section.id}`}>{section.label}</h3>
                      <p>{section.note}</p>
                    </div>
                    <span>{sectionItems.filter((item) => item.included).length}</span>
                  </div>

                  {sectionItems.length === 0 ? (
                    <p className="section-empty">{section.id === "blocker" ? "今天没有发现明确阻塞。" : "这一栏暂时没有内容。"}</p>
                  ) : (
                    <div className="item-list">
                      {sectionItems.map((item) => (
                        <article className={`report-item ${item.included ? "" : "item-excluded"}`} key={item.id}>
                          {editingId === item.id ? (
                            <div className="edit-panel">
                              <label htmlFor={`title-${item.id}`}>事项标题</label>
                              <input id={`title-${item.id}`} value={editingTitle} onChange={(event) => setEditingTitle(event.target.value)} />
                              <label htmlFor={`detail-${item.id}`}>补充说明</label>
                              <textarea id={`detail-${item.id}`} value={editingDetail} onChange={(event) => setEditingDetail(event.target.value)} rows={3} />
                              <div className="edit-actions">
                                <button type="button" onClick={() => saveEdit(item.id)}>保存修改</button>
                                <button className="quiet-button" type="button" onClick={() => setEditingId(null)}>取消</button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="item-main">
                                <label className="include-control">
                                  <input type="checkbox" checked={item.included} onChange={() => toggleIncluded(item.id)} />
                                  <span aria-hidden="true" />
                                  <span className="sr-only">{item.included ? "从日报排除" : "加入日报"}</span>
                                </label>
                                <div className="item-copy">
                                  <div className="item-title-row">
                                    <h4>{item.title}</h4>
                                    <div className="item-badges">
                                      {item.preserved ? <span className="preserved-badge">本次未重新发现</span> : null}
                                      {(item.manualFields?.length ?? 0) > 0 ? <span className="manual-badge">人工修改</span> : null}
                                      <span className={`confidence confidence-${item.confidence}`}>{confidenceLabels[item.confidence]}</span>
                                    </div>
                                  </div>
                                  {item.detail ? <p>{item.detail}</p> : null}
                                </div>
                              </div>

                              <div className="item-toolbar">
                                <button type="button" onClick={() => toggleEvidence(item.id)} aria-expanded={expandedEvidence.includes(item.id)}>
                                  {expandedEvidence.includes(item.id) ? "收起证据" : `查看 ${item.evidence.length} 条证据`}
                                </button>
                                <button type="button" onClick={() => beginEdit(item)}>编辑</button>
                                <label className="move-control">
                                  <span className="sr-only">移动栏目</span>
                                  <select value={item.section} onChange={(event) => moveItem(item.id, event.target.value as SectionId)}>
                                    {sections.map((option) => <option value={option.id} key={option.id}>{option.label}</option>)}
                                  </select>
                                </label>
                                <button className="danger-link" type="button" onClick={() => removeItem(item.id)}>移除</button>
                              </div>

                              {expandedEvidence.includes(item.id) ? (
                                <div className="evidence-panel">
                                  <p className="evidence-label">事实证据</p>
                                  <ul>
                                    {item.evidence.map((evidence) => (
                                      <li key={`${evidence.source}-${evidence.text}`}><span>{evidence.source}</span>{evidence.text}</li>
                                    ))}
                                  </ul>
                                </div>
                              ) : null}
                            </>
                          )}
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          <section className="candidate-panel" aria-labelledby="candidate-title">
            <button className="candidate-toggle" type="button" onClick={() => setCandidateOpen((current) => !current)} aria-expanded={candidateOpen}>
              <span><strong id="candidate-title">待确认的活动</strong><small>弱证据不会自动进入日报</small></span>
              <span>{candidates.length} 项 · {candidateOpen ? "收起" : "展开"}</span>
            </button>
            {candidateOpen ? (
              <div className="candidate-list">
                {candidates.length === 0 ? <p className="candidate-empty">候选项已经处理完了。</p> : candidates.map((candidate) => (
                  <article className="candidate-item" key={candidate.id}>
                    <div>
                      <p className="candidate-reason">{candidate.reason}</p>
                      <h4>{candidate.title}</h4>
                      <p>{candidate.detail}</p>
                    </div>
                    <div className="candidate-actions">
                      <button type="button" onClick={() => includeCandidate(candidate)}>加入日报</button>
                      <button className="quiet-button" type="button" onClick={() => ignoreCandidate(candidate.id)}>本次忽略</button>
                    </div>
                  </article>
                ))}
              </div>
            ) : null}
          </section>

          <div className="report-actions">
            <div>
              <strong>{stage === "confirmed" ? "今天已经收好尾了。" : "确认前，你仍可修改任何一项。"}</strong>
              <span>日报只保存在当前设备，不会自动发送。</span>
            </div>
            <button className="primary-button confirm-button" type="button" onClick={confirmReport}>
              {stage === "confirmed" ? "再次复制日报" : "确认并复制"}
            </button>
          </div>
        </section>
      )}

      <footer className="site-footer">
        <span>Today, Done. · 可靠草稿，不替你编故事</span>
        <span>数据保留 30 天</span>
      </footer>

      {activeSource ? (
        <div className="permission-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setActiveSourceId(null);
        }}>
          <section className="permission-dialog" role="dialog" aria-modal="true" aria-labelledby="permission-title" aria-describedby="permission-description">
            <div className="permission-dialog-heading">
              <div>
                <p className="eyebrow">连接前确认 · 只读</p>
                <h2 id="permission-title">{activeSource.name}会提供什么？</h2>
              </div>
              <button className="dialog-close" type="button" onClick={() => setActiveSourceId(null)} aria-label="关闭授权说明">关闭</button>
            </div>
            <p id="permission-description" className="permission-intro">只有你主动连接后才会开始读取。第一版申请的最小范围如下：</p>
            <ul className="permission-list">
              {activeSource.permissions.map((permission) => <li key={permission}>{permission}</li>)}
            </ul>
            <div className="permission-boundary">
              <strong>明确不读取</strong>
              <p>{activeSource.boundary}</p>
            </div>
            <div className={`connection-status ${activeSource.id === "feishu" ? (feishuStatus?.connected ? "connection-status-success" : "") : (activeLocalStatus?.connected ? "connection-status-success" : "")}`} role="status">
              <span aria-hidden="true" />
              {activeSource.id === "feishu" ? (
                <div>
                  <strong>{!helperAvailable ? "本地数据助手未启动" : feishuStatus?.connected ? `已连接${feishuStatus.userName ? ` · ${feishuStatus.userName}` : ""}` : feishuStatus?.authenticated ? "飞书登录有效，等待你确认连接" : "等待飞书用户授权"}</strong>
                  <small>{!helperAvailable ? "请先启动本机只读数据助手。" : feishuStatus?.connected ? "仅本工具可读取已说明的日历与任务范围。" : feishuStatus?.authenticated ? "点击“同意并连接”后，才会保存本工具的本地授权选择。" : "完成最小只读授权后，点击“重新检查授权”。"}</small>
                </div>
              ) : (
                <div>
                  <strong>{!helperAvailable ? "本地数据助手未启动" : activeLocalStatus?.connected ? `你已经成功链接${activeLocalSourceId === "git" ? " Git 仓库" : "工作文档"}` : "当前未授权目录"}</strong>
                  <small>{!helperAvailable ? "请先启动本机只读数据助手。" : activeLocalStatus?.connected ? `授权已保存在本机，当前共 ${activeLocalStatus.roots.length} 个${activeLocalSourceId === "git" ? "仓库" : "文档目录"}；连接成功不代表已读取内容。` : "添加目录后只保存白名单，不会立刻扫描内容。"}</small>
                </div>
              )}
            </div>
            {activeLocalSourceId ? (
              <div className="path-authorizer">
                <label htmlFor={`${activeLocalSourceId}-path`}>{activeLocalSourceId === "git" ? "Git 仓库" : "工作文档文件夹"}绝对路径</label>
                <div className="path-field">
                  <input
                    id={`${activeLocalSourceId}-path`}
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    value={pathInputs[activeLocalSourceId]}
                    onChange={(event) => setPathInputs((current) => ({ ...current, [activeLocalSourceId]: event.target.value }))}
                    placeholder={activeLocalSourceId === "git" ? "/work/project 或 C:\\work\\project" : "/Documents/work 或 C:\\Documents\\work"}
                    aria-describedby={`${activeLocalSourceId}-path-help`}
                  />
                  <button className="quiet-button" type="button" onClick={() => void connectLocalSource(activeLocalSourceId, "manual")} disabled={connectionBusy || !helperAvailable}>添加此路径</button>
                </div>
                <p className="path-helper" id={`${activeLocalSourceId}-path-help`}>
                  {activeLocalSourceId === "git" ? "子目录会自动归一到仓库根目录；系统选择器不可用时可手动输入。" : "只授权这个文件夹；系统选择器不可用时可手动输入。"}
                </p>
                {activeLocalStatus?.roots.length ? (
                  <ul className="authorized-roots" aria-label="已授权目录">
                    {activeLocalStatus.roots.map((root) => (
                      <li key={root}>
                        <code title={root}>{root}</code>
                        <button type="button" onClick={() => void removeLocalRoot(activeLocalSourceId, root)} disabled={connectionBusy} aria-label={`撤销 ${root} 的授权`}>撤销</button>
                      </li>
                    ))}
                  </ul>
                ) : <p className="authorized-empty">还没有授权任何目录。</p>}
              </div>
            ) : null}
            <div className="permission-actions">
              {activeSource.id === "feishu" ? (
                feishuStatus?.connected ? (
                  <>
                    <button className="primary-button" type="button" onClick={() => { setActiveSourceId(null); void generateRealReport(); }}>生成今日总结</button>
                    <button className="quiet-button danger-button" type="button" onClick={disconnectFeishu} disabled={connectionBusy}>断开本工具</button>
                  </>
                ) : (
                  <>
                    <button className="primary-button" type="button" onClick={connectFeishu} disabled={connectionBusy || !helperAvailable || !feishuStatus?.authenticated}>
                      {connectionBusy ? "正在检查…" : feishuStatus?.authenticated ? "同意并连接" : "等待飞书授权"}
                    </button>
                    <button className="quiet-button" type="button" onClick={refreshFeishuStatus} disabled={connectionBusy}>重新检查授权</button>
                  </>
                )
              ) : (
                <>
                  <button className="primary-button" type="button" onClick={() => activeLocalSourceId && void connectLocalSource(activeLocalSourceId, "pick")} disabled={connectionBusy || !helperAvailable}>
                    {connectionBusy ? "正在处理…" : activeLocalSourceId === "git" ? "选择 Git 仓库" : "选择文档文件夹"}
                  </button>
                  {activeLocalStatus?.connected ? (
                    <button className="quiet-button danger-button" type="button" onClick={() => activeLocalSourceId && void disconnectLocalSource(activeLocalSourceId)} disabled={connectionBusy}>全部断开</button>
                  ) : (
                    <button className="quiet-button" type="button" onClick={() => setActiveSourceId(null)}>暂不连接</button>
                  )}
                </>
              )}
            </div>
          </section>
        </div>
      ) : null}
      <div className={`toast ${toast ? "toast-visible" : ""}`} role="status" aria-live="polite">{toast}</div>
    </main>
  );
}
