import { extractSourceLocations } from "../evaluation/feedbackAdapter";
import type {
  EvaluationBadcase,
  EvaluationDimensionScore,
  EvaluationFeedback,
  LlmTraceEntry,
} from "../types";

export function summarizeTraces(
  traces: readonly LlmTraceEntry[],
): EvaluationFeedback["metering"] | undefined {
  if (traces.length === 0) return undefined;
  const promptTokens = traces.reduce((sum, t) => sum + t.promptTokens, 0);
  const completionTokens = traces.reduce(
    (sum, t) => sum + t.completionTokens,
    0,
  );
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    costUsd: null,
    callCount: traces.length,
  };
}

export function buildLocalFeedbackFromDetails(params: {
  title: string;
  status: string;
  score: number | null;
  timeMs: number | null;
  memoryKb: number | null;
  summary: string;
  output: string;
  details?: Record<string, unknown>;
  traces: LlmTraceEntry[];
}): EvaluationFeedback {
  const dimensions: EvaluationDimensionScore[] = Array.isArray(
    params.details?.dimensions,
  )
    ? (params.details!.dimensions as Array<Record<string, unknown>>)
        .filter(
          (d) => d && typeof d.name === "string" && typeof d.score === "number",
        )
        .map((d) => ({
          name: String(d.name),
          score: Number(d.score),
          maxScore: typeof d.max_score === "number" ? d.max_score : 100,
        }))
    : [];

  const rawCases = Array.isArray(params.details?.badcases)
    ? params.details!.badcases
    : Array.isArray(params.details?.cases)
      ? params.details!.cases
      : [];
  const badcases: EvaluationBadcase[] = [];
  for (let i = 0; i < rawCases.length; i++) {
    const c = rawCases[i] as Record<string, unknown>;
    if (!c || typeof c !== "object") continue;
    const status = String(c.status ?? "FAIL");
    if (
      Array.isArray(params.details?.cases) &&
      /^(AC|PASS|PASSED|OK)$/i.test(status)
    ) {
      continue;
    }
    const msg = typeof c.message === "string" ? c.message : undefined;
    badcases.push({
      caseId: String(c.case_id ?? c.id ?? `#${i + 1}`),
      status,
      input: typeof c.input === "string" ? c.input : undefined,
      expected:
        typeof c.expected === "string"
          ? c.expected
          : typeof c.expected_output === "string"
            ? c.expected_output
            : undefined,
      actual:
        typeof c.actual === "string"
          ? c.actual
          : typeof c.actual_output === "string"
            ? c.actual_output
            : undefined,
      message: msg,
      location: msg ? extractSourceLocations(msg)[0] : undefined,
    });
  }

  return {
    source: "local_mock",
    title: params.title,
    status: params.status,
    score: params.score,
    maxScore: 100,
    summary: params.summary,
    output: params.output,
    timeMs: params.timeMs,
    memoryKb: params.memoryKb,
    metering: summarizeTraces(params.traces),
    dimensions,
    badcases,
    traces: params.traces,
    locations: extractSourceLocations(params.output),
  };
}
