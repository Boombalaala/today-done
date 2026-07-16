"use client";

import { useEffect, useMemo, useState } from "react";

type SectionId = "completed" | "output" | "collaboration" | "blocker" | "next";
type Confidence = "high" | "medium" | "low";
type AppStage = "idle" | "collecting" | "review" | "confirmed";
type SourceState = "ready" | "collecting" | "done" | "error";

type Evidence = { source: string; text: string };
type ReportItem = {
  id: string;
  section: SectionId;
  title: string;
  detail?: string;
  confidence: Confidence;
  evidence: Evidence[];
  included: boolean;
};
type CandidateItem = ReportItem & { reason: string };
type Source = {
  id: string;
  name: string;
  detail: string;
  state: SourceState;
};

const sections: Array<{ id: SectionId; label: string; note: string }> = [
  { id: "completed", label: "今天完成", note: "有明确完成证据的事项" },
  { id: "output", label: "关键产出", note: "今天留下的代码、文档和方案" },
  { id: "collaboration", label: "会议与协作", note: "真实参与并可核验的协作" },
  { id: "blocker", label: "问题与阻塞", note: "只记录明确出现的阻塞" },
  { id: "next", label: "明天继续", note: "未完成工作与明确待办" },
];

const baseSources: Source[] = [
  { id: "calendar", name: "飞书日历", detail: "预约与实际会议", state: "ready" },
  { id: "tasks", name: "飞书任务", detail: "完成、延期与待办", state: "ready" },
  { id: "git", name: "Git", detail: "提交与工作区改动", state: "ready" },
  { id: "docs", name: "工作文档", detail: "白名单文档变化", state: "ready" },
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
  ready: "待读取",
  collecting: "读取中",
  done: "已完成",
  error: "读取失败",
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

function reportToText(items: ReportItem[]) {
  const lines = [`今天干了啥 · ${displayDate()}`, ""];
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

export default function Home() {
  const [stage, setStage] = useState<AppStage>("idle");
  const [sources, setSources] = useState<Source[]>(baseSources);
  const [items, setItems] = useState<ReportItem[]>([]);
  const [candidates, setCandidates] = useState<CandidateItem[]>([]);
  const [expandedEvidence, setExpandedEvidence] = useState<string[]>([]);
  const [candidateOpen, setCandidateOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [editingDetail, setEditingDetail] = useState("");
  const [toast, setToast] = useState("");
  const storageKey = `today-did:${localDateKey()}`;

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      const saved = window.localStorage.getItem(storageKey);
      if (!saved) return;
      try {
        const parsed = JSON.parse(saved) as {
          stage: AppStage;
          items: ReportItem[];
          candidates: CandidateItem[];
        };
        setStage(parsed.stage === "confirmed" ? "confirmed" : "review");
        setItems(parsed.items);
        setCandidates(parsed.candidates);
        setSources(baseSources.map((source) => ({ ...source, state: "done" })));
      } catch {
        window.localStorage.removeItem(storageKey);
      }
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [storageKey]);

  useEffect(() => {
    if (stage !== "review" && stage !== "confirmed") return;
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({ stage, items, candidates, savedAt: new Date().toISOString() }),
    );
  }, [stage, items, candidates, storageKey]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 3200);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const includedCount = useMemo(() => items.filter((item) => item.included).length, [items]);

  async function generateReport() {
    if (stage === "collecting") return;
    setStage("collecting");
    setSources(baseSources);
    setExpandedEvidence([]);
    setCandidateOpen(false);

    for (const source of baseSources) {
      setSources((current) => current.map((item) => item.id === source.id ? { ...item, state: "collecting" } : item));
      await delay(420);
      setSources((current) => current.map((item) => item.id === source.id ? { ...item, state: "done" } : item));
    }

    await delay(480);
    setItems(sampleItems);
    setCandidates(sampleCandidates);
    setStage("review");
    setToast("今日草稿已生成，请快速确认中可信内容");
  }

  function toggleEvidence(id: string) {
    setExpandedEvidence((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  function toggleIncluded(id: string) {
    setItems((current) => current.map((item) => item.id === id ? { ...item, included: !item.included } : item));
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
    setItems((current) => current.map((item) => item.id === id ? {
      ...item,
      title,
      detail: editingDetail.trim(),
      confidence: "high",
    } : item));
    setEditingId(null);
    setStage("review");
    setToast("修改已保存");
  }

  function moveItem(id: string, section: SectionId) {
    setItems((current) => current.map((item) => item.id === id ? { ...item, section } : item));
    setStage("review");
  }

  function removeItem(id: string) {
    setItems((current) => current.filter((item) => item.id !== id));
    setEditingId(null);
    setStage("review");
    setToast("已从日报移除，原始证据仍然保留");
  }

  function includeCandidate(candidate: CandidateItem) {
    setItems((current) => [...current, { ...candidate, included: true, confidence: "high" }]);
    setCandidates((current) => current.filter((item) => item.id !== candidate.id));
    setStage("review");
    setToast("已加入日报，并标记为人工确认");
  }

  function ignoreCandidate(id: string) {
    setCandidates((current) => current.filter((item) => item.id !== id));
    setToast("本次已忽略");
  }

  async function confirmReport() {
    const text = reportToText(items);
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
          <span className="brand-name">今天干了啥</span>
        </div>
        <p className="date-label">{displayDate()}</p>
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
          <button className="primary-button" type="button" onClick={generateReport} disabled={stage === "collecting"}>
            {stage === "collecting" ? "正在整理今天…" : stage === "idle" ? "生成今日总结" : "重新生成总结"}
          </button>
          <p className="privacy-note">只读数据 · 默认本地保存 · 不自动发送</p>
        </div>
      </section>

      <section className="source-strip" aria-label="数据源状态">
        {sources.map((source) => (
          <div className={`source-item source-${source.state}`} key={source.id}>
            <span className="source-state" aria-hidden="true" />
            <span>
              <strong>{source.name}</strong>
              <small>{stage === "collecting" ? stateLabels[source.state] : source.detail}</small>
            </span>
          </div>
        ))}
      </section>

      {stage === "idle" ? (
        <section className="empty-board" aria-labelledby="empty-title">
          <div className="paper-mark" aria-hidden="true">01</div>
          <div>
            <p className="eyebrow">今天的工作纸还空着</p>
            <h2 id="empty-title">点击一次，先生成一份可靠草稿。</h2>
            <p>预约但未参加的会议、只有修改时间的文档、单纯逾期的任务，都不会被夸大成成果。</p>
          </div>
          <ol className="mini-steps" aria-label="生成步骤">
            <li><span>1</span>收集事实</li>
            <li><span>2</span>合并同类事项</li>
            <li><span>3</span>由你最终确认</li>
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
              <span>{sources.every((source) => source.state === "done") ? "整理中" : "等待中"}</span>
            </div>
          </div>
        </section>
      ) : (
        <section className="report-board" id="report-content" aria-labelledby="report-title">
          <div className="report-heading">
            <div>
              <p className="eyebrow">今日草稿</p>
              <h2 id="report-title">{includedCount} 项工作，等你最后确认</h2>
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
                                    <span className={`confidence confidence-${item.confidence}`}>{confidenceLabels[item.confidence]}</span>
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
        <span>今天干了啥 · 可靠草稿，不替你编故事</span>
        <span>数据保留 30 天</span>
      </footer>
      <div className={`toast ${toast ? "toast-visible" : ""}`} role="status" aria-live="polite">{toast}</div>
    </main>
  );
}
