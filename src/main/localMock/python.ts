import * as fs from "node:fs/promises";
import * as path from "node:path";
import { extractSourceLocations } from "../evaluation/feedbackAdapter";
import type { EvaluationFeedback } from "../types";
import { buildLocalFeedbackFromDetails, summarizeTraces } from "./feedback";
import { execProcess } from "./process";
import type { LocalLlmMockServer } from "./server";

/** 构造轨道 B 子进程注入的 Mock LLM 与路径环境变量（不覆盖调用方显式传入的 `env` 覆盖项）。 */
export function buildPythonMockEnv(options: {
  entryFilePath: string;
  cwd: string;
  sampleInput?: string;
  mockServerBaseUrl: string;
  env?: Record<string, string>;
}): Record<string, string> {
  const gatewayUrl = options.mockServerBaseUrl.replace(/\/v1\/?$/, "");
  return {
    OPENAI_BASE_URL: options.mockServerBaseUrl,
    OPENAI_API_BASE: options.mockServerBaseUrl,
    NOJ_LLM_GATEWAY_URL: gatewayUrl,
    OPENAI_API_KEY: "noj-local-mock",
    NOJ_LLM_TOKEN: "noj-local-mock",
    NOJ_LLM_ALLOWED_MODELS: "mock-gpt-4o-mini",
    NOJ_ENTRY_FILE: path.relative(options.cwd, options.entryFilePath),
    NOJ_SUBMISSION_FILE: options.entryFilePath,
    NOJ_SAMPLE_INPUT: options.sampleInput ?? "",
    ...options.env,
  };
}

/** 轨道 B：零 Docker 轻量 Python 调试（优先 `.noj/local_eval.py`，否则直接执行当前脚本）。 */
export async function runPythonMockTrack(options: {
  pythonBinary: string;
  title: string;
  entryFilePath: string;
  workspaceRoot?: string;
  sampleInput?: string;
  mockServer: LocalLlmMockServer;
  env?: Record<string, string>;
}): Promise<EvaluationFeedback> {
  const cwd = options.workspaceRoot ?? path.dirname(options.entryFilePath);
  const localEvalPath = path.join(cwd, ".noj", "local_eval.py");
  let hasLocalEval = false;
  try {
    await fs.access(localEvalPath);
    hasLocalEval = true;
  } catch {
    hasLocalEval = false;
  }

  const targetScript = hasLocalEval ? localEvalPath : options.entryFilePath;
  const startedAt = Date.now();
  const exec = await execProcess(options.pythonBinary, [targetScript], {
    cwd,
    stdinText: options.sampleInput,
    timeoutMs: 60_000,
    env: buildPythonMockEnv({
      entryFilePath: options.entryFilePath,
      cwd,
      sampleInput: options.sampleInput,
      mockServerBaseUrl: options.mockServer.baseUrl,
      env: options.env,
    }),
  });
  const elapsedMs = Date.now() - startedAt;
  const traces = options.mockServer.getTraces();

  const structured = parseStructuredLocalStdout(exec.stdout);
  const combinedOutput = [
    exec.stdout.trim(),
    exec.stderr.trim() ? `[stderr]\n${exec.stderr.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  if (structured) {
    const rawScore =
      typeof structured.score === "number" ? structured.score : null;
    const score =
      rawScore !== null && rawScore > 100
        ? Number((rawScore / 100).toFixed(2))
        : rawScore;
    return buildLocalFeedbackFromDetails({
      title: options.title,
      status:
        typeof structured.status === "string"
          ? structured.status
          : exec.exitCode === 0
            ? "finished"
            : "error",
      score,
      timeMs: elapsedMs,
      memoryKb: null,
      summary:
        typeof structured.summary === "string"
          ? structured.summary
          : hasLocalEval
            ? "已完成 .noj/local_eval.py 本地验证"
            : "已完成本地 Mock 运行",
      output: combinedOutput,
      details: structured,
      traces,
    });
  }

  const ok = exec.exitCode === 0;
  return {
    source: "local_mock",
    title: options.title,
    status: ok ? "finished" : "error",
    score: ok ? 100 : 0,
    maxScore: 100,
    summary: hasLocalEval
      ? `.noj/local_eval.py 退出码 ${exec.exitCode}`
      : `Python 本地 Mock 运行退出码 ${exec.exitCode}`,
    output: combinedOutput || "(无标准输出)",
    timeMs: elapsedMs,
    memoryKb: null,
    metering: summarizeTraces(traces),
    dimensions: [],
    badcases: ok
      ? []
      : [
          {
            caseId: "local-run",
            status: "RE",
            input: options.sampleInput,
            actual: exec.stderr || exec.stdout,
            message: `进程退出码 ${exec.exitCode}`,
            location: extractSourceLocations(exec.stderr || exec.stdout)[0],
          },
        ],
    traces,
    locations: extractSourceLocations(combinedOutput),
  };
}

function parseStructuredLocalStdout(
  stdout: string,
): Record<string, unknown> | undefined {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].startsWith("__NOJ_RESULT__:")
      ? lines[i].slice("__NOJ_RESULT__:".length).trim()
      : lines[i];
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    try {
      const obj = JSON.parse(line) as unknown;
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        return obj as Record<string, unknown>;
      }
    } catch {
      continue;
    }
  }
  return undefined;
}
