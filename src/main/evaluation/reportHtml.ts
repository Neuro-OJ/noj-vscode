import * as crypto from "node:crypto";
import { escapeHtml } from "../ui/html";
import type {
  EvaluationBadcase,
  EvaluationDimensionScore,
  LlmTraceEntry,
  SourceLocation,
} from "../types";
import { extractSourceLocations } from "./feedbackAdapter";
import {
  isPassedCase,
  type ReportCase,
  type ReportFeedback,
  type ReportSubtask,
} from "./reportData";

/** 生成纯 SVG 能力维度雷达图（少于 3 维时退化为进度条视图）。 */
export function renderRadarSvg(
  dimensions: readonly EvaluationDimensionScore[],
): string {
  if (dimensions.length === 0) return "";
  if (dimensions.length < 3) {
    return dimensions
      .map((dim) => {
        const pct = Math.max(
          0,
          Math.min(100, (dim.score / Math.max(dim.maxScore, 1)) * 100),
        );
        return `<div class="dim-bar-row"><span>${escapeHtml(dim.name)}</span><div class="dim-bar-track"><div class="dim-bar-fill" style="width:${pct.toFixed(1)}%"></div></div><span class="num">${dim.score.toFixed(1)}/${dim.maxScore}</span></div>`;
      })
      .join("");
  }

  const size = 280;
  const cx = size / 2;
  const cy = size / 2;
  const radius = 86;
  const count = dimensions.length;

  const pointAt = (index: number, ratio: number): [number, number] => {
    const angle = (Math.PI * 2 * index) / count - Math.PI / 2;
    return [
      cx + Math.cos(angle) * radius * ratio,
      cy + Math.sin(angle) * radius * ratio,
    ];
  };

  const rings = [0.25, 0.5, 0.75, 1]
    .map((ratio) => {
      const pts = dimensions
        .map((_, idx) =>
          pointAt(idx, ratio)
            .map((n) => n.toFixed(1))
            .join(","),
        )
        .join(" ");
      return `<polygon points="${pts}" fill="none" stroke="currentColor" stroke-opacity="0.18" stroke-width="1" />`;
    })
    .join("");

  const axes = dimensions
    .map((dim, idx) => {
      const [x, y] = pointAt(idx, 1);
      const [lx, ly] = pointAt(idx, 1.24);
      const anchor = lx < cx - 8 ? "end" : lx > cx + 8 ? "start" : "middle";
      return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.2" stroke-width="1" />
<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" dominant-baseline="middle" fill="currentColor" font-size="11">${escapeHtml(dim.name)} (${dim.score.toFixed(0)})</text>`;
    })
    .join("");

  const valuePts = dimensions
    .map((dim, idx) => {
      const ratio = Math.max(
        0,
        Math.min(1, dim.score / Math.max(dim.maxScore, 1)),
      );
      return pointAt(idx, ratio)
        .map((n) => n.toFixed(1))
        .join(",");
    })
    .join(" ");

  return `<svg viewBox="0 0 ${size} ${size}" class="radar-svg" role="img" aria-label="能力维度雷达图">
    ${rings}
    ${axes}
    <polygon points="${valuePts}" fill="#38bdf8" fill-opacity="0.28" stroke="var(--primary, #0369a1)" stroke-width="2" />
  </svg>`;
}

function renderLocation({ file, line }: SourceLocation): string {
  return `<button class="loc-link" data-file="${escapeHtml(file)}" data-line="${line}">${escapeHtml(file)}:${line}</button>`;
}

function renderBadcases(badcases: readonly EvaluationBadcase[]): string {
  if (badcases.length === 0) return "";
  const items = badcases
    .map((bc) => {
      const locBtn = bc.location ? renderLocation(bc.location) : "";
      const msg = bc.message
        ? `<div class="bc-msg">${escapeHtml(bc.message)}</div>`
        : "";
      const inputHtml =
        bc.input !== undefined
          ? `<div class="diff-col"><div class="diff-label">输入</div><pre>${escapeHtml(bc.input)}</pre></div>`
          : "";
      const diffHtml =
        bc.expected !== undefined || bc.actual !== undefined
          ? `<div class="diff-grid">
              ${inputHtml}
              <div class="diff-col"><div class="diff-label">期望输出</div><pre>${escapeHtml(bc.expected ?? "-")}</pre></div>
              <div class="diff-col"><div class="diff-label">实际输出</div><pre>${escapeHtml(bc.actual ?? "-")}</pre></div>
            </div>`
          : inputHtml;
      return `<article class="badcase-card">
        <div class="badcase-head">
          <span class="badcase-id">${escapeHtml(bc.caseId)}</span>
          <span class="pill err">${escapeHtml(bc.status)}</span>
          ${locBtn}
        </div>
        ${msg}
        ${diffHtml}
      </article>`;
    })
    .join("\n");
  return `<section class="panel"><h2>失败用例对比 (Badcases)</h2>${items}</section>`;
}

function renderCaseRows(
  cases: readonly ReportCase[],
  showScores: boolean,
  averageScore?: string,
): string {
  const rowClass = showScores ? "case-row" : "case-row no-score";
  return cases
    .map((row) => {
      const score =
        row.score === undefined
          ? (averageScore ?? '<span class="muted">未提供</span>')
          : formatCaseScore(row);
      const cells = `<span class="case-id">${escapeHtml(row.label)}</span>
      <span>${row.status ? `<span class="pill ${isPassedCase(row.status, row.score, row.maxScore) ? "ok" : "err"}">${escapeHtml(row.status)}</span>` : "—"}</span>
      ${showScores ? `<span class="num case-score">${score}</span>` : ""}`;
      const resources = [
        row.timeMs == null ? "" : `耗时 ${row.timeMs} ms`,
        row.memoryKb == null ? "" : `内存 ${row.memoryKb} KiB`,
      ]
        .filter(Boolean)
        .join(" · ");
      const outputs = [
        ["输入", row.input],
        ["期望输出", row.expected],
        ["实际输出", row.actual],
      ]
        .map(([label, output]) =>
          output === undefined
            ? ""
            : `<div class="diff-col"><div class="diff-label">${label}</div><pre>${escapeHtml(output)}</pre></div>`,
        )
        .join("");
      const location = row.location ? renderLocation(row.location) : "";
      if (!row.message && !resources && !outputs && !location) {
        return `<div class="${rowClass}">${cells}</div>`;
      }
      return `<details class="test-case"><summary class="${rowClass}">${cells}</summary><div class="case-detail">
      ${row.message ? `<p class="case-message">${escapeHtml(row.message)}</p>` : ""}
      ${resources ? `<p class="num muted">${resources}</p>` : ""}
      ${location}
      ${outputs ? `<div class="diff-grid">${outputs}</div>` : ""}
    </div></details>`;
    })
    .join("");
}

function formatCaseScore(data: { score?: number; maxScore?: number }): string {
  if (data.score === undefined) return "—";
  return data.maxScore === undefined
    ? String(data.score)
    : `${data.score} / ${data.maxScore}`;
}

function renderTestCases(
  subtasks: readonly ReportSubtask[],
  cases: readonly ReportCase[],
  totalScore?: number,
  unmatchedBadcases: readonly ReportCase[] = [],
): string {
  if (subtasks.length === 0 && cases.length === 0) return "";
  const allRows = [
    ...cases,
    ...subtasks.flatMap((subtask) => subtask.cases),
    ...unmatchedBadcases,
  ];
  const hasReportedScores = allRows.some((row) => row.score !== undefined);
  const averageScore =
    !hasReportedScores && totalScore !== undefined && allRows.length > 0
      ? (totalScore / allRows.length).toFixed(2)
      : undefined;
  const showScores = hasReportedScores || averageScore !== undefined;
  const note =
    averageScore !== undefined
      ? '<p class="case-note muted">均分按总得分除以已显示的测试点数计算。</p>'
      : allRows.length > 0 && !showScores
        ? '<p class="case-note muted">服务器未返回逐点得分。</p>'
        : "";
  const heading = `<div class="case-row case-heading${showScores ? "" : " no-score"}"><span>测试点</span><span>判定</span>${showScores ? `<span class="case-score">${averageScore === undefined ? "得分" : "均分"}</span>` : ""}</div>`;
  const groups = subtasks
    .map(
      (subtask) => `<section class="subtask">
    <div class="case-row subtask-summary"><h3>子任务 ${escapeHtml(subtask.id)}</h3><span>${escapeHtml(subtask.status ?? "")}</span><span class="num case-score">${formatCaseScore(subtask)}</span></div>
    ${subtask.cases.length ? heading + renderCaseRows(subtask.cases, showScores, averageScore) : ""}
  </section>`,
    )
    .join("");
  const unmatched =
    unmatchedBadcases.length > 0
      ? `<section class="subtask"><h3>未关联的失败记录</h3>${heading}${renderCaseRows(unmatchedBadcases, showScores)}</section>`
      : "";
  return `<section class="panel"><h2>测试点明细</h2>${note}${groups}${cases.length ? heading + renderCaseRows(cases, showScores, averageScore) : ""}${unmatched}</section>`;
}

function renderMetrics(
  metrics: readonly [string, string | undefined][],
): string {
  const cards = metrics
    .map(([label, value]) =>
      value === undefined
        ? ""
        : `<div class="metric-card"><div class="metric-label">${escapeHtml(label)}</div><div class="metric-value num">${escapeHtml(value)}</div></div>`,
    )
    .join("");
  return cards ? `<section class="metrics">${cards}</section>` : "";
}

function renderTraces(traces: readonly LlmTraceEntry[]): string {
  if (traces.length === 0) return "";
  const maxEnd = Math.max(
    1,
    ...traces.map((t) => t.startedAtMs + Math.max(t.durationMs, 1)),
  );
  const rows = traces
    .map((trace) => {
      const leftPct = Math.min(95, (trace.startedAtMs / maxEnd) * 100);
      const widthPct = Math.max(
        4,
        Math.min(100 - leftPct, (Math.max(trace.durationMs, 1) / maxEnd) * 100),
      );
      return `<div class="trace-row">
        <div class="trace-meta">
          <span class="num">#${trace.index}</span>
          <strong>${escapeHtml(trace.model)}</strong>
          <span class="pill ${trace.status === "ok" ? "ok" : "err"}">${escapeHtml(trace.status)}</span>
          <span class="num muted">${trace.durationMs} ms · ${trace.promptTokens}→${trace.completionTokens} tok</span>
        </div>
        <div class="waterfall-track">
          <div class="waterfall-bar" style="left:${leftPct.toFixed(1)}%;width:${widthPct.toFixed(1)}%"></div>
        </div>
        <details class="trace-detail">
          <summary>请求 / 响应摘要</summary>
          <div class="diff-grid">
            <div class="diff-col"><div class="diff-label">请求</div><pre>${escapeHtml(trace.requestPreview || "-")}</pre></div>
            <div class="diff-col"><div class="diff-label">响应</div><pre>${escapeHtml(trace.responsePreview || "-")}</pre></div>
          </div>
        </details>
      </div>`;
    })
    .join("\n");
  return `<section class="panel"><h2>LLM 调用 Trace 瀑布流</h2>${rows}</section>`;
}

/** 生成评测报告 Webview HTML。 */
export function renderReportHtml(
  feedback: ReportFeedback,
  nonce = crypto.randomBytes(16).toString("hex"),
): string {
  const sourceBadge =
    feedback.source === "local_mock"
      ? "本地 Mock"
      : feedback.source === "self_test"
        ? "云端 Self-Test"
        : "正式提交";
  const submission = feedback.submission;
  const hidden = feedback.hidden || submission?.visibility === "hidden";
  const result =
    !hidden && submission?.visibility === "cases" ? submission : undefined;
  const summaryOnly = submission?.visibility === "summary";
  const showDetails = !hidden && !summaryOnly && !result?.compileFailed;
  const verdict =
    submission && submission.visibility !== "hidden"
      ? submission.verdict
      : feedback.status;
  const grade: { score?: number; maxScore?: number } = submission
    ? submission.visibility === "hidden"
      ? {}
      : submission
    : { score: feedback.score ?? undefined, maxScore: feedback.maxScore };
  const labels = new Map([
    ["finished", "评测完成"],
    ["error", "评测失败"],
    ["pending", "等待评测"],
    ["judging", "评测中"],
    ["CE", "CE · 编译失败"],
  ]);
  const isPass =
    isPassedCase(verdict, grade.score, grade.maxScore) ||
    (!submission &&
      /^finished$/i.test(verdict) &&
      feedback.score === feedback.maxScore);
  const statusClass = isPass
    ? "ok"
    : /error|fail|^(WA|RE|TLE|MLE|OLE|CE|SE|FE)$/i.test(verdict)
      ? "err"
      : "warn";

  const metrics: Array<[string, string | undefined]> = [
    [
      "得分",
      grade.score === undefined
        ? undefined
        : grade.maxScore === undefined
          ? `${grade.score.toFixed(2)} 分`
          : `${grade.score.toFixed(2)} / ${grade.maxScore}`,
    ],
    [
      "测试点通过",
      result?.passed == null ? undefined : `${result.passed} / ${result.total}`,
    ],
    ["耗时", feedback.timeMs == null ? undefined : `${feedback.timeMs} ms`],
    [
      "内存",
      feedback.memoryKb == null ? undefined : `${feedback.memoryKb} KiB`,
    ],
  ];
  const metering = showDetails ? feedback.metering : undefined;
  const usage: Array<[string, string | undefined]> = [];
  if (metering) {
    usage.push(
      [
        "Token 用量",
        `${metering.totalTokens} (${metering.promptTokens}/${metering.completionTokens})`,
      ],
      [
        "估算成本",
        metering.costUsd == null
          ? undefined
          : `$${metering.costUsd.toFixed(4)}`,
      ],
      ["LLM 调用", `${metering.callCount} 次`],
    );
  }

  const radarHtml =
    showDetails && feedback.dimensions.length
      ? `<section class="panel"><h2>分项能力雷达</h2><div class="radar-wrap">${renderRadarSvg(feedback.dimensions)}</div></section>`
      : "";

  const locations = submission
    ? extractSourceLocations(feedback.output ?? "")
    : feedback.locations;
  const locationsHtml =
    showDetails && locations.length
      ? `<section class="panel"><h2>源码定位跳转</h2><div class="loc-list">${locations
          .map(renderLocation)
          .join(" ")}</div></section>`
      : "";

  const outputHtml =
    showDetails && feedback.source !== "submission" && feedback.output
      ? `<section class="panel"><h2>评测输出</h2><pre>${escapeHtml(feedback.output)}</pre>${feedback.outputTruncated ? '<p class="muted">[输出已截断]</p>' : ""}</section>`
      : "";
  const summaryDiagnostic =
    !hidden && summaryOnly ? submission.compileError : undefined;
  const compileError = summaryDiagnostic ?? result?.compileError;
  const resultHtml =
    result?.compileFailed || summaryDiagnostic
      ? `<section class="panel"><h2>编译诊断</h2>${compileError ? `<pre>${escapeHtml(compileError)}</pre>` : '<p class="muted">服务器未提供编译诊断。</p>'}</section>`
      : showDetails
        ? result
          ? renderTestCases(
              result.subtasks,
              result.cases,
              result.total === undefined ? undefined : result.score,
              result.unmatchedBadcases,
            )
          : renderBadcases(feedback.badcases)
        : "";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(feedback.title)}</title>
<style>
  :root {
    --bg: var(--vscode-editor-background, #0b1120);
    --panel: var(--vscode-editorWidget-background, #111827);
    --sunken: var(--vscode-textCodeBlock-background, #070b14);
    --border: var(--vscode-panel-border, #1e293b);
    --text: var(--vscode-editor-foreground, #f8fafc);
    --text-secondary: var(--vscode-descriptionForeground, #94a3b8);
    --muted: #64748b;
    --primary: #38bdf8; --ok: #00e07a; --warn: #fbbf24; --err: #fb7185;
  }
  body.vscode-light {
    --bg: #f7f8fa; --panel: #ffffff; --sunken: #f1f5f9; --border: #e2e8f0;
    --text: #0f172a; --text-secondary: #475569; --muted: #64748b;
    --primary: #0369a1; --ok: #047857; --warn: #b45309; --err: #be123c;
  }
  body { margin: 0; padding: 20px 24px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); }
  .num { font-variant-numeric: tabular-nums; }
  .muted { color: var(--text-secondary); }
  .panel { background: var(--panel); border: 1px solid var(--border); border-radius: 6px; padding: 16px 20px; margin-bottom: 16px; }
  .panel h2 { margin: 0 0 12px; font-size: 15px; }
  .hero { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
  .hero h1 { margin: 0; font-size: 18px; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 12px; border: 1px solid var(--border); color: var(--text-secondary); }
  .pill.ok { color: var(--ok); border-color: var(--ok); }
  .pill.warn { color: var(--warn); border-color: var(--warn); }
  .pill.err { color: var(--err); border-color: var(--err); }
  .metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 140px), 1fr)); gap: 10px; margin-bottom: 16px; }
  .metric-card { background: var(--panel); border: 1px solid var(--border); border-radius: 6px; padding: 10px 14px; }
  .metric-label { font-size: 12px; color: var(--muted); }
  .metric-value { font-size: 16px; font-weight: 600; margin-top: 4px; }
  .radar-wrap { display: flex; flex-direction: column; align-items: center; }
  .radar-svg { width: 280px; height: 280px; max-width: 100%; }
  .dim-bar-row { display: grid; grid-template-columns: 120px 1fr 80px; gap: 10px; align-items: center; width: 100%; margin: 6px 0; font-size: 13px; }
  .dim-bar-track { height: 8px; background: var(--sunken); border: 1px solid var(--border); border-radius: 4px; overflow: hidden; }
  .dim-bar-fill { height: 100%; background: var(--primary); }
  .badcase-card, .trace-row { border-top: 1px solid var(--border); padding-top: 10px; margin-top: 10px; }
  .badcase-card:first-of-type, .trace-row:first-of-type { border-top: 0; padding-top: 0; margin-top: 0; }
  .badcase-head, .trace-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
  .case-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, .75fr); align-items: center; gap: 8px; padding: 8px 6px; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
  .case-row.no-score { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  .case-note { margin: 0 0 8px; font-size: 12px; }
  .case-heading { font-size: 12px; color: var(--text-secondary); }
  .case-id { padding-inline-start: 1em; }
  .case-score { text-align: right; }
  .subtask + .subtask { margin-top: 16px; }
  .subtask-summary { background: var(--sunken); }
  .subtask-summary h3 { margin: 0; font-size: 13px; }
  summary.case-row { cursor: pointer; }
  summary.case-row .case-id { position: relative; }
  summary.case-row .case-id::before { content: '▸'; position: absolute; left: 0; }
  .test-case[open] summary.case-row .case-id::before { content: '▾'; }
  .case-detail { display: grid; gap: 8px; min-width: 0; padding: 8px 12px 12px; border-bottom: 1px solid var(--border); }
  .case-detail p { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
  .case-detail .loc-link { justify-self: start; }
  .diff-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 10px; min-width: 0; }
  .diff-col { min-width: 0; }
  .diff-label { font-size: 12px; color: var(--text-secondary); margin-bottom: 4px; }
  pre { margin: 0; padding: 8px 10px; background: var(--sunken); border: 1px solid var(--border); border-radius: 4px; overflow: auto; max-height: 22rem; font-size: 12px; }
  .waterfall-track { position: relative; height: 10px; background: var(--sunken); border: 1px solid var(--border); border-radius: 4px; margin: 6px 0; }
  .waterfall-bar { position: absolute; top: 0; bottom: 0; background: var(--primary); border-radius: 4px; }
  .loc-link { background: transparent; color: var(--primary); border: 1px solid var(--primary); border-radius: 4px; padding: 2px 8px; cursor: pointer; font-family: ui-monospace, monospace; font-size: 12px; }
  .loc-list { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
</head>
<body>
  <header class="panel hero">
    <div>
      <h1>${escapeHtml(feedback.title)}</h1>
      ${hidden ? "<p>结果暂未公开</p>" : showDetails && feedback.summary ? `<p class="muted" style="margin:6px 0 0">${escapeHtml(feedback.summary)}</p>` : ""}
    </div>
    <div style="display:flex;gap:8px;align-items:center">
      <span class="pill">${escapeHtml(sourceBadge)}</span>
      ${hidden ? "" : `<span class="pill ${statusClass}">${escapeHtml(labels.get(verdict) ?? verdict)}</span>`}
    </div>
  </header>
  ${hidden ? "" : renderMetrics(submission ? metrics : [...metrics, ...usage])}
  ${resultHtml}
  ${submission ? renderMetrics(usage) : ""}
  ${radarHtml}
  ${locationsHtml}
  ${showDetails ? renderTraces(feedback.traces) : ""}
  ${outputHtml}
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.addEventListener("click", (event) => {
      const target = event.target.closest(".loc-link");
      if (!target) return;
      vscode.postMessage({
        type: "openLocation",
        file: target.getAttribute("data-file"),
        line: Number(target.getAttribute("data-line"))
      });
    });
  </script>
</body>
</html>`;
}
