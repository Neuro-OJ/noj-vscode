import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { DirtyDocumentLike } from "../workspace/documents";

export type SubmissionTransportMode = "code" | "zip" | "prediction";

/** 仅 artifact 模式允许打包多文件 ZIP；code 与 prediction 各自走单文件提交路径。 */
export function resolveSubmissionTransportMode(
  submissionMode: "code" | "artifact" | "prediction",
): SubmissionTransportMode {
  if (submissionMode === "artifact") return "zip";
  if (submissionMode === "prediction") return "prediction";
  return "code";
}

/** 与后端 prediction-format.ts 对齐的预测数据文件扩展名白名单。 */
export const PREDICTION_FILE_EXTENSIONS = [
  ".csv",
  ".tsv",
  ".jsonl",
  ".json",
  ".txt",
  ".npy",
  ".npz",
  ".parquet",
] as const;

/** 判断路径是否属于支持上传的预测数据文件扩展名。 */
export function isSupportedPredictionFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return (PREDICTION_FILE_EXTENSIONS as readonly string[]).includes(ext);
}

export interface PredictionFileResolverDeps {
  workspaceRoot?: string;
  configuredEntryFile?: string;
  activeFilePath?: string;
  documents?: readonly DirtyDocumentLike[];
  workspacePredictionFiles?: () => Promise<string[]>;
  pickFromList?: (
    candidates: string[],
  ) => Promise<string | "browse" | undefined>;
  browseSingleFile?: () => Promise<string | undefined>;
}

async function statFileSize(filePath: string): Promise<number | undefined> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() ? stat.size : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 解析 prediction 模式的单文件提交目标：
 * 1. 当前激活编辑器本身是支持的数据文件时优先使用；
 * 2. 否则检查工作区配置的预测入口文件（如 `predictions.csv` / `.jsonl` / `.npy`）；
 * 3. 再否则扫描工作区数据文件供选择，或弹出单文件选择器。
 */
export async function resolvePredictionFile(
  deps: PredictionFileResolverDeps,
): Promise<string | undefined> {
  if (deps.activeFilePath && isSupportedPredictionFile(deps.activeFilePath)) {
    return deps.activeFilePath;
  }

  let configuredPath: string | undefined;
  let configuredSize: number | undefined;
  if (
    deps.workspaceRoot &&
    deps.configuredEntryFile &&
    isSupportedPredictionFile(deps.configuredEntryFile)
  ) {
    configuredPath = path.resolve(deps.workspaceRoot, deps.configuredEntryFile);
    const resolvedConfigured = configuredPath;
    const isDirtyInEditor = Boolean(
      deps.documents?.some(
        (doc) =>
          doc.scheme === "file" &&
          doc.isDirty &&
          path.resolve(doc.fsPath) === resolvedConfigured,
      ),
    );
    configuredSize = await statFileSize(configuredPath);
    if (
      isDirtyInEditor ||
      (configuredSize !== undefined && configuredSize > 0)
    ) {
      return configuredPath;
    }
  }

  const candidates = deps.workspacePredictionFiles
    ? await deps.workspacePredictionFiles()
    : [];
  if (candidates.length === 1) {
    return candidates[0];
  }
  if (candidates.length > 1 && deps.pickFromList) {
    const picked = await deps.pickFromList(candidates);
    if (picked === undefined) return undefined;
    if (picked !== "browse") return picked;
  }

  const browsed = deps.browseSingleFile
    ? await deps.browseSingleFile()
    : undefined;
  if (browsed) return browsed;
  if (configuredPath && configuredSize !== undefined) return configuredPath;
  return undefined;
}
