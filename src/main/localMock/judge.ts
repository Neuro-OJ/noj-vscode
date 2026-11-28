import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { extractSourceLocations } from "../evaluation/feedbackAdapter";
import type { EvaluationFeedback } from "../types";
import { packWorkspaceZip } from "../workspace/zipBuilder";
import { buildLocalFeedbackFromDetails } from "./feedback";
import { execProcess } from "./process";
import { inferOiLanguage, validateOiRuntimeConfig } from "./runtime";
import type { LocalLlmMockServer } from "./server";

export const DEFAULT_EVALUATOR_IMAGE = "noj-evaluator-python:latest";

export const DEFAULT_SOLUTION_IMAGE = "noj-solution-python:latest";

/** 检测本机是否安装并可执行 `noj-judge`。 */
export async function isLocalJudgeAvailable(
  binary = "noj-judge",
): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const child = spawn(binary, ["run-local", "--help"], {
      stdio: "ignore",
    });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
}

/** 校验镜像名称最后一段（不含 tag）是否符合 `noj-judge` 的受信前缀约定。 */
export function isApprovedJudgeImage(
  image: unknown,
  prefix = "noj-",
): image is string {
  if (typeof image !== "string") return false;
  if (
    image.length === 0 ||
    image.trim() !== image ||
    image.includes("..") ||
    image.includes("\0")
  ) {
    return false;
  }
  const basename = image.split("/").pop() ?? image;
  const name = basename.split(":")[0] ?? basename;
  return name.startsWith(prefix);
}

function resolveApprovedJudgeImage(
  preferred: unknown,
  fromConfig: unknown,
  fallback: string,
): string {
  if (isApprovedJudgeImage(preferred)) return preferred;
  if (isApprovedJudgeImage(fromConfig)) return fromConfig;
  return fallback;
}

/** 构造用于 `noj-judge run-local` 的同构 `JudgeTask` JSON。 */
export function buildLocalJudgeTask(params: {
  code: string;
  fileName: string;
  language?: string;
  submissionMode?: "code" | "artifact" | "prediction";
  judgeType?: "dual" | "oi";
  gatewayUrl?: string;
  evaluatorImage?: string;
  solutionImage?: string;
  runtimeConfig?: Record<string, unknown>;
}): Record<string, unknown> {
  const mode = params.submissionMode ?? "code";
  const judgeType = params.judgeType ?? "dual";

  if (judgeType === "oi") {
    if (mode !== "code") {
      throw new Error("OI 题目本地评测仅支持单文件源码提交模式（code）");
    }
    const oiRuntime = validateOiRuntimeConfig(params.runtimeConfig);
    const language = inferOiLanguage(params.fileName, params.language);
    if (!language || !oiRuntime.languages.includes(language)) {
      throw new Error(
        `OI 题目仅支持 ${oiRuntime.languages.join("/")} 源码文件，当前文件 ${params.fileName} 不受支持`,
      );
    }
    return {
      submission_id: `local-${Date.now()}`,
      problem_id: "local-problem",
      user_id: "local-user",
      submission_mode: "code",
      judge_type: "oi",
      download_url: null,
      runtime_config: oiRuntime,
      language,
      code: params.code,
      file_name: params.fileName,
    };
  }

  const evaluatorFromRc =
    params.runtimeConfig?.evaluator &&
    typeof params.runtimeConfig.evaluator === "object"
      ? (params.runtimeConfig.evaluator as Record<string, unknown>)
      : undefined;
  const solutionFromRc =
    params.runtimeConfig?.solution &&
    typeof params.runtimeConfig.solution === "object"
      ? (params.runtimeConfig.solution as Record<string, unknown>)
      : undefined;
  const evaluatorImage = resolveApprovedJudgeImage(
    params.evaluatorImage,
    evaluatorFromRc?.image,
    DEFAULT_EVALUATOR_IMAGE,
  );
  const solutionImage = resolveApprovedJudgeImage(
    params.solutionImage,
    solutionFromRc?.image,
    DEFAULT_SOLUTION_IMAGE,
  );
  const runtimeConfig = {
    ...params.runtimeConfig,
    evaluator: {
      command: "python3 evaluate.py",
      time_limit_ms: 30000,
      memory_limit_mb: 512,
      ...evaluatorFromRc,
      image: evaluatorImage,
    },
    solution: {
      call_timeout_ms: 10000,
      memory_limit_mb: 512,
      ...solutionFromRc,
      image: solutionImage,
    },
  };

  return {
    submission_id: `local-${Date.now()}`,
    problem_id: "local-problem",
    user_id: "local-user",
    submission_mode: mode,
    judge_type: judgeType,
    download_url: null,
    runtime_config: runtimeConfig,
    language: "python3",
    code: params.code,
    file_name: params.fileName,
    llm: {
      gateway_url: params.gatewayUrl ?? "mock://echo",
      eval_token: "noj-local-mock",
      provider_id: "mock",
      allowed_models: ["mock-gpt-4o-mini"],
    },
  };
}

/** 轨道 A：调用本机 `noj-judge run-local` 运行本地容器评测。 */
export async function runLocalJudgeTrack(options: {
  binary: string;
  title: string;
  code: string;
  fileName: string;
  language?: string;
  workspaceRoot?: string;
  submissionMode?: "code" | "artifact" | "prediction";
  judgeType?: "dual" | "oi";
  supportPackagePath?: string;
  mockServer?: LocalLlmMockServer;
  allowNetwork?: boolean;
  evaluatorImage?: string;
  solutionImage?: string;
  runtimeConfig?: Record<string, unknown>;
}): Promise<EvaluationFeedback> {
  const judgeType = options.judgeType ?? "dual";
  const hasZipSupportPackage = Boolean(
    options.supportPackagePath &&
    path.extname(options.supportPackagePath).toLowerCase() === ".zip",
  );
  if (judgeType === "dual" && !hasZipSupportPackage) {
    throw new Error(
      "双容器本地评测需要题目的支持包（.zip），或请切换轻量 Python Mock 模式（Track B）",
    );
  }
  if (judgeType === "oi" && !hasZipSupportPackage) {
    throw new Error(
      "OI 题目本地容器评测（Track A）需要包含测试数据的支持包（.zip）",
    );
  }
  const gatewayUrl =
    options.allowNetwork && options.mockServer
      ? `http://host.docker.internal:${options.mockServer.port}/v1`
      : "mock://echo";
  const task = buildLocalJudgeTask({
    code: options.code,
    fileName: options.fileName,
    language: options.language,
    submissionMode: options.submissionMode,
    judgeType: options.judgeType,
    gatewayUrl,
    evaluatorImage: options.evaluatorImage,
    solutionImage: options.solutionImage,
    runtimeConfig: options.runtimeConfig,
  });

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "noj-vscode-local-"));
  try {
    const taskPath = path.join(tempDir, "task.json");
    await fs.writeFile(taskPath, JSON.stringify(task, null, 2), "utf8");

    const args = ["run-local", "--task", taskPath];
    if (options.supportPackagePath) {
      args.push("--support-package", options.supportPackagePath);
    }
    if (options.submissionMode === "artifact" && options.workspaceRoot) {
      const zip = await packWorkspaceZip(options.workspaceRoot);
      const zipPath = path.join(tempDir, "artifact.zip");
      await fs.writeFile(zipPath, zip.buffer);
      args.push("--artifact", zipPath);
    }
    if (options.allowNetwork && judgeType !== "oi") {
      args.push("--allow-network");
    }

    const exec = await execProcess(options.binary, args, {
      cwd: options.workspaceRoot,
      timeoutMs: 120_000,
    });

    const parsed = parseLocalJudgeOutput(exec.stdout);
    const traces =
      judgeType === "oi" ? [] : (options.mockServer?.getTraces() ?? []);
    if (!parsed) {
      const combined = [exec.stdout, exec.stderr].filter(Boolean).join("\n");
      return {
        source: "local_mock",
        title: options.title,
        status: exec.exitCode === 0 ? "finished" : "error",
        score: null,
        maxScore: 100,
        summary: `noj-judge 退出码 ${exec.exitCode}`,
        output: combined || "noj-judge 未返回结构化结果",
        dimensions: [],
        badcases: [],
        traces,
        locations: extractSourceLocations(combined),
      };
    }

    const result = (parsed.result ?? {}) as Record<string, unknown>;
    const rawScore = typeof result.score === "number" ? result.score : null;
    const output =
      typeof result.output === "string" ? result.output : exec.stderr;
    const details =
      result.details && typeof result.details === "object"
        ? (result.details as Record<string, unknown>)
        : undefined;
    return buildLocalFeedbackFromDetails({
      title: options.title,
      status:
        (typeof result.status === "string" ? result.status : undefined) ??
        (exec.exitCode === 0 ? "finished" : "error"),
      score: rawScore !== null ? Number((rawScore / 100).toFixed(2)) : null,
      timeMs:
        typeof parsed.wall_ms === "number"
          ? parsed.wall_ms
          : typeof result.time_ms === "number"
            ? result.time_ms
            : null,
      memoryKb: typeof result.memory_kb === "number" ? result.memory_kb : null,
      summary:
        typeof parsed.error === "string"
          ? parsed.error
          : Array.isArray(parsed.notes) && parsed.notes.length > 0
            ? parsed.notes.join("；")
            : "noj-judge run-local 执行完成",
      output,
      details,
      traces,
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

function parseLocalJudgeOutput(
  stdout: string,
): Record<string, unknown> | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
