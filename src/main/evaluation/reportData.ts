import type {
  EvaluationBadcase,
  EvaluationFeedback,
  SubmissionDetail,
} from "../types";
import {
  asNumber,
  asRecord,
  asString,
  extractSourceLocations,
} from "./feedbackAdapter";

interface Score {
  score?: number;
  maxScore?: number;
}

export interface ReportCase
  extends Omit<EvaluationBadcase, "caseId" | "status">, Score {
  caseId?: string;
  label: string;
  status?: string;
  timeMs?: number;
  memoryKb?: number;
  showDetails: boolean;
}

export interface ReportSubtask extends Score {
  id: string;
  status?: string;
  cases: ReportCase[];
}

type SubmissionReportDetails =
  | { visibility: "hidden" }
  | ({ visibility: "summary"; verdict: string; compileError?: string } & Score)
  | ({
      visibility: "cases";
      verdict: string;
      compileFailed: boolean;
      compileError?: string;
      subtasks: ReportSubtask[];
      cases: ReportCase[];
      unmatchedBadcases?: ReportCase[];
      passed?: number;
      total?: number;
    } & Score);

export interface ReportFeedback extends EvaluationFeedback {
  submission?: SubmissionReportDetails;
}

export function isPassedCase(
  status: string,
  score?: number,
  maxScore?: number,
): boolean {
  return (
    /^(ac|accepted|pass|passed|ok|correct)$/i.test(status) &&
    (score === undefined || maxScore === undefined || score >= maxScore)
  );
}

function readScore(value: Record<string, unknown>, scale = 1): Score {
  const score = asNumber(value.score);
  const maxScore = asNumber(value.max_score);
  return {
    score: score === undefined ? undefined : score / scale,
    maxScore: maxScore === undefined ? undefined : maxScore / scale,
  };
}

function readId(value: unknown): string | undefined {
  return asString(value) ?? asNumber(value)?.toString();
}

function readCases(
  value: unknown,
  visibility: "visible" | "hidden" | "explicit" = "visible",
): ReportCase[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item, index) => {
    const row = asRecord(item);
    if (!row) return [];
    const status =
      asString(row.verdict) ??
      asString(row.status) ??
      (typeof row.content_ok === "boolean"
        ? row.content_ok
          ? "AC"
          : "WA"
        : undefined);
    const showDetails =
      visibility !== "hidden" &&
      row.hidden !== true &&
      row.visibility !== "hidden" &&
      (visibility !== "explicit" || row.visibility === "visible");
    const caseId =
      readId(row.case_id) || readId(row.caseId) || readId(row.id) || undefined;
    const testCase: ReportCase = {
      caseId,
      label: caseId ?? `#${index + 1}`,
      status,
      ...readScore(row),
      timeMs: asNumber(row.time_ms),
      memoryKb: asNumber(row.memory_kb),
      showDetails,
    };
    if (!showDetails) return [testCase];
    const reason = asString(
      row.reasoning ?? row.message ?? row.error ?? row.reason ?? row.feedback,
    );
    const errorType = asString(
      row.error_type ?? row.errorType ?? row.termination_reason,
    );
    const message =
      errorType && reason ? `[${errorType}] ${reason}` : (reason ?? errorType);
    const location = asRecord(row.location);
    const file = asString(location?.file ?? row.file);
    const line = asNumber(location?.line ?? row.line);
    return [
      {
        ...testCase,
        message,
        input: asString(row.input),
        expected: asString(row.expected_output ?? row.expected),
        actual: asString(row.actual_output ?? row.actual),
        location:
          file && line && line > 0
            ? { file, line }
            : message
              ? extractSourceLocations(message)[0]
              : undefined,
      },
    ];
  });
}

function supplementCases(
  rows: readonly ReportCase[],
  extraRows: readonly ReportCase[],
): void {
  const byId = new Map(
    extraRows.flatMap((row) =>
      row.showDetails && row.caseId !== undefined
        ? [[row.caseId, row] as const]
        : [],
    ),
  );
  for (const row of rows) {
    const extra =
      row.showDetails && row.caseId !== undefined
        ? byId.get(row.caseId)
        : undefined;
    if (!extra) continue;
    row.score ??= extra.score;
    row.maxScore ??= extra.maxScore;
    row.message ??= extra.message;
    row.input ??= extra.input;
    row.expected ??= extra.expected;
    row.actual ??= extra.actual;
    row.location ??= extra.location;
  }
}

/** 补齐提交报告所需的数据，保留结果 JSON 使用的原始反馈对象。 */
export function buildSubmissionReportView(
  feedback: EvaluationFeedback,
  detail: SubmissionDetail,
  rawFeedback: Record<string, unknown> | null,
): ReportFeedback {
  if (
    feedback.hidden ||
    detail.resource_available === false ||
    detail.result_visibility === "hidden" ||
    rawFeedback?.visibility === "hidden" ||
    rawFeedback?.visible === false
  ) {
    return { ...feedback, submission: { visibility: "hidden" } };
  }

  const details = detail.result?.details;
  const oi = asRecord(details?.oi);
  const oiGrade = oi ? readScore(oi, 100) : undefined;
  const resultScore = asNumber(detail.result?.score);
  const grade = {
    score:
      asNumber(rawFeedback?.score) !== undefined
        ? (feedback.score ?? undefined)
        : resultScore === undefined
          ? oiGrade?.score
          : resultScore / 100,
    maxScore: oiGrade?.maxScore ?? asNumber(rawFeedback?.max_score),
  };
  const verdict =
    detail.result?.verdict ??
    asString(oi?.verdict) ??
    asString(rawFeedback?.verdict) ??
    feedback.status;
  if (
    detail.result_visibility === "summary" ||
    rawFeedback?.visibility === "summary"
  ) {
    return {
      ...feedback,
      submission: {
        visibility: "summary",
        verdict,
        ...grade,
        // ACM 摘要只公开提交详情中的这条编译诊断。
        compileError:
          verdict === "CE" ? asString(oi?.compile_error) : undefined,
      },
    };
  }

  const diagnostic = asString(
    oi?.compile_error ?? details?.compile_error ?? rawFeedback?.compile_error,
  );
  const compileFailed =
    Boolean(diagnostic) ||
    /^(CE|compil(e|ation)[ _-]?(error|failed))$/i.test(verdict);
  if (compileFailed) {
    return {
      ...feedback,
      submission: {
        visibility: "cases",
        verdict: "CE",
        ...grade,
        compileFailed,
        compileError: diagnostic || feedback.output,
        subtasks: [],
        cases: [],
      },
    };
  }

  const rawSubtasks = oi?.subtasks ?? details?.subtasks;
  const subtasks: ReportSubtask[] = Array.isArray(rawSubtasks)
    ? rawSubtasks.flatMap((item, index) => {
        const subtask = asRecord(item);
        if (!subtask) return [];
        return [
          {
            id: readId(subtask.id) ?? `#${index + 1}`,
            status: asString(subtask.verdict) ?? asString(subtask.status),
            ...readScore(subtask, oi ? 100 : 1),
            cases: readCases(subtask.cases, oi ? "explicit" : "visible"),
          },
        ];
      })
    : [];
  const feedbackCases = readCases(rawFeedback?.cases);
  const detailCases = readCases(details?.cases);
  const flatCases = detailCases.length > 0 ? detailCases : feedbackCases;
  const availableCases =
    flatCases.length > 0
      ? flatCases
      : [
          ...readCases(oi?.cases, "explicit"),
          ...readCases(asRecord(details?.visible)?.cases),
          ...readCases(asRecord(details?.hidden)?.cases, "hidden"),
        ];
  const groupedCases = subtasks.flatMap((subtask) => subtask.cases);
  const groupedIds = new Set(groupedCases.map((row) => row.caseId));
  const ungroupedCases = availableCases.filter(
    (row) => row.caseId === undefined || !groupedIds.has(row.caseId),
  );
  const allCases = [...groupedCases, ...ungroupedCases];
  const badcases = readCases(rawFeedback?.badcases ?? details?.badcases);
  supplementCases(groupedCases, availableCases);
  supplementCases(allCases, feedbackCases);
  supplementCases(allCases, badcases);
  const reportedIds = new Set(allCases.map((row) => row.caseId));
  const hasCaseRows = allCases.length > 0;
  const hasAnonymousRows = reportedIds.has(undefined);
  const unmatchedBadcases: ReportCase[] = [];
  for (const row of badcases) {
    if (!row.showDetails) continue;
    if (row.caseId !== undefined) {
      if (reportedIds.has(row.caseId)) continue;
      reportedIds.add(row.caseId);
    }
    if (hasCaseRows && (row.caseId === undefined || hasAnonymousRows)) {
      // 缺少稳定 ID 时，可展示诊断，但无法确认它是否与已有测试点重复。
      unmatchedBadcases.push(row);
    } else {
      ungroupedCases.push(row);
      allCases.push(row);
    }
  }
  const total =
    hasCaseRows && unmatchedBadcases.length === 0 ? allCases.length : undefined;
  const hasPassCounts =
    total !== undefined && allCases.every((row) => row.status !== undefined);
  const passed = hasPassCounts
    ? allCases.filter(
        (row) =>
          row.status && isPassedCase(row.status, row.score, row.maxScore),
      ).length
    : undefined;

  return {
    ...feedback,
    submission: {
      visibility: "cases",
      verdict,
      ...grade,
      compileFailed,
      subtasks,
      cases: ungroupedCases,
      unmatchedBadcases,
      passed,
      total,
    },
  };
}
