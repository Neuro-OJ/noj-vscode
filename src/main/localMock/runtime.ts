import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { OiRuntimeConfig, WorkspaceProblemConfig } from "../types";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 校验完整 OI 运行时配置（与 `noj-judge/src/oi/mod.rs` 的 `OiRuntimeConfig` 及 `score_submission` 契约对齐）。
 * 缺少 `languages`、`checker` 或非空 `subtasks` 时立即抛出错误，绝不构造残缺配置。
 */
export function validateOiRuntimeConfig(value: unknown): OiRuntimeConfig {
  if (!isPlainObject(value)) {
    throw new Error(
      "OI 本地评测需要完整的 runtime_config 对象（包含 backend、languages、time_limit_ms、memory_limit_mb、checker 与非空 subtasks）",
    );
  }
  const backend = value.backend;
  if (backend !== "native" && backend !== "wasm") {
    throw new Error("OI runtime_config.backend 必须为 native 或 wasm");
  }
  const languages = value.languages;
  if (
    !Array.isArray(languages) ||
    languages.length === 0 ||
    languages.some((lang) => lang !== "c" && lang !== "cc") ||
    new Set(languages).size !== languages.length
  ) {
    throw new Error(
      "OI runtime_config.languages 必须为非空且不重复的 c / cc 数组",
    );
  }
  if (
    typeof value.time_limit_ms !== "number" ||
    !Number.isSafeInteger(value.time_limit_ms) ||
    value.time_limit_ms <= 0
  ) {
    throw new Error("OI runtime_config.time_limit_ms 必须为正整数");
  }
  if (
    typeof value.memory_limit_mb !== "number" ||
    !Number.isSafeInteger(value.memory_limit_mb) ||
    value.memory_limit_mb <= 0
  ) {
    throw new Error("OI runtime_config.memory_limit_mb 必须为正整数");
  }

  const checker = value.checker;
  if (!isPlainObject(checker)) {
    throw new Error("OI runtime_config 缺少 checker 配置");
  }
  if (
    checker.type !== "default" &&
    checker.type !== "strict" &&
    checker.type !== "testlib"
  ) {
    throw new Error(
      "OI runtime_config.checker.type 必须为 default、strict 或 testlib",
    );
  }
  if (
    checker.type === "testlib" &&
    (typeof checker.path !== "string" || checker.path.trim().length === 0)
  ) {
    throw new Error("testlib checker 必须指定非空的 checker.path");
  }

  const subtasks = value.subtasks;
  if (!Array.isArray(subtasks) || subtasks.length === 0) {
    throw new Error("OI runtime_config.subtasks 必须是非空数组");
  }

  const subtaskIds = new Set<string>();
  const caseInputs = new Set<string>();
  let totalScore = 0;

  for (let i = 0; i < subtasks.length; i++) {
    const subtask = subtasks[i];
    if (!isPlainObject(subtask)) {
      throw new Error(`OI runtime_config.subtasks[${i}] 必须是对象`);
    }
    if (typeof subtask.id !== "string" || subtask.id.length === 0) {
      throw new Error(`OI runtime_config.subtasks[${i}].id 不能为空`);
    }
    if (subtaskIds.has(subtask.id)) {
      throw new Error(`OI runtime_config 存在重复子任务 ID：${subtask.id}`);
    }
    subtaskIds.add(subtask.id);

    if (
      typeof subtask.score !== "number" ||
      !Number.isFinite(subtask.score) ||
      subtask.score <= 0
    ) {
      throw new Error(
        `OI runtime_config.subtasks[${i}].score 必须为大于 0 的有限数值`,
      );
    }
    totalScore += subtask.score;

    if (!Array.isArray(subtask.cases) || subtask.cases.length === 0) {
      throw new Error(
        `OI runtime_config.subtasks[${i}].cases 必须为非空测试点数组`,
      );
    }
    for (let j = 0; j < subtask.cases.length; j++) {
      const testCase = subtask.cases[j];
      if (
        !isPlainObject(testCase) ||
        typeof testCase.input !== "string" ||
        testCase.input.length === 0 ||
        typeof testCase.output !== "string" ||
        testCase.output.length === 0
      ) {
        throw new Error(
          `OI runtime_config.subtasks[${i}].cases[${j}] 缺少非空 input 或 output 路径`,
        );
      }
      if (caseInputs.has(testCase.input)) {
        throw new Error(
          `OI runtime_config 存在重复测试点输入：${testCase.input}`,
        );
      }
      caseInputs.add(testCase.input);
    }
  }

  if (Math.abs(totalScore - 100) > 1e-6) {
    throw new Error(`OI 子任务总分必须为 100，当前为 ${totalScore}`);
  }

  for (let i = 0; i < subtasks.length; i++) {
    const subtask = subtasks[i] as Record<string, unknown>;
    if (subtask.depends_on !== undefined) {
      if (!Array.isArray(subtask.depends_on)) {
        throw new Error(
          `OI runtime_config.subtasks[${i}].depends_on 必须是数组`,
        );
      }
      for (const dep of subtask.depends_on) {
        if (
          typeof dep !== "string" ||
          dep === subtask.id ||
          !subtaskIds.has(dep)
        ) {
          throw new Error(
            `OI runtime_config.subtasks[${i}] 存在无效的子任务依赖：${String(dep)}`,
          );
        }
      }
    }
  }

  return value as unknown as OiRuntimeConfig;
}

/** 判断配置是否为完整合法的 `OiRuntimeConfig`。 */
export function isValidOiRuntimeConfig(
  value: unknown,
): value is OiRuntimeConfig {
  try {
    validateOiRuntimeConfig(value);
    return true;
  } catch {
    return false;
  }
}

/** 根据文件名或显式语言推断 OI 源码语言标识（`c` / `cc`）。 */
export function inferOiLanguage(
  fileName: string,
  explicitLanguage?: string,
): "c" | "cc" | undefined {
  if (explicitLanguage === "c" || explicitLanguage === "cc") {
    return explicitLanguage;
  }
  const ext = path.extname(fileName).toLowerCase();
  if (ext === ".c") return "c";
  if (ext === ".cc" || ext === ".cpp" || ext === ".cxx") return "cc";
  return undefined;
}

async function readJsonObject(
  filePath: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return isPlainObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 从本地工作区读取完整的 OI `runtime_config`：
 * 依次检查 `.noj/problem.json` 中的 `runtimeConfig`、`.noj/oi-runtime.json`、
 * `.noj/runtime-config.json` 与工作区根目录 `problem.json` 中的 `runtime_config`。
 */
export async function loadLocalOiRuntimeConfig(
  workspaceRoot: string | undefined,
  wsConfig?: WorkspaceProblemConfig,
): Promise<Record<string, unknown> | undefined> {
  if (
    wsConfig?.runtimeConfig &&
    isValidOiRuntimeConfig(wsConfig.runtimeConfig)
  ) {
    return wsConfig.runtimeConfig;
  }
  if (!workspaceRoot) return undefined;

  for (const rel of [
    path.join(".noj", "oi-runtime.json"),
    path.join(".noj", "runtime-config.json"),
  ]) {
    const obj = await readJsonObject(path.join(workspaceRoot, rel));
    if (obj && isValidOiRuntimeConfig(obj)) {
      return obj;
    }
  }

  const rootManifest = await readJsonObject(
    path.join(workspaceRoot, "problem.json"),
  );
  if (
    rootManifest &&
    isPlainObject(rootManifest.runtime_config) &&
    isValidOiRuntimeConfig(rootManifest.runtime_config)
  ) {
    return rootManifest.runtime_config;
  }

  return undefined;
}
