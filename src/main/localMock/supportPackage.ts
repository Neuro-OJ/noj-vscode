import * as fs from "node:fs/promises";
import * as path from "node:path";
import { NOJ_DIR } from "../workspace/config";
import { isValidOiRuntimeConfig } from "./runtime";

export const DEFAULT_SUPPORT_PACKAGE_REL_PATH = path.join(
  NOJ_DIR,
  "support-package.zip",
);

export interface SupportPackageResolverDeps {
  workspaceRoot?: string;
  configuredPath?: string;
  pickSupportPackage?: () => Promise<string | undefined>;
}

async function isValidSupportPackageZip(filePath: string): Promise<boolean> {
  if (path.extname(filePath).toLowerCase() !== ".zip") {
    return false;
  }
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

/**
 * 解析 Track A（`noj-judge run-local`）所需的题目支持包 `.zip` 路径：
 * 1. 若配置了 `configuredPath`（相对工作区或绝对路径），校验其为存在且后缀为 `.zip` 的文件；
 * 2. 否则自动探测工作区内 `.noj/support-package.zip`；
 * 3. 若仍未找到，调用 `pickSupportPackage` 向用户请求选择，并在取消或文件无效时返回 `undefined`。
 */
export async function resolveSupportPackagePath(
  deps: SupportPackageResolverDeps,
): Promise<string | undefined> {
  const configured = deps.configuredPath?.trim();
  if (configured) {
    if (!path.isAbsolute(configured) && !deps.workspaceRoot) {
      return undefined;
    }
    const resolved = path.isAbsolute(configured)
      ? path.resolve(configured)
      : path.resolve(deps.workspaceRoot!, configured);
    return (await isValidSupportPackageZip(resolved)) ? resolved : undefined;
  }

  if (deps.workspaceRoot) {
    const defaultZip = path.resolve(
      deps.workspaceRoot,
      DEFAULT_SUPPORT_PACKAGE_REL_PATH,
    );
    if (await isValidSupportPackageZip(defaultZip)) {
      return defaultZip;
    }
  }

  const picked = deps.pickSupportPackage
    ? await deps.pickSupportPackage()
    : undefined;
  if (!picked) return undefined;
  const resolvedPicked = path.resolve(picked);
  return (await isValidSupportPackageZip(resolvedPicked))
    ? resolvedPicked
    : undefined;
}

export const DUAL_SUPPORT_PACKAGE_REQUIRED_MESSAGE =
  "双容器本地评测需要题目的支持包（.zip），或请切换轻量 Python Mock 模式（Track B）";

export const OI_TRACK_A_CONFIG_REQUIRED_MESSAGE =
  "OI 题目本地容器评测（Track A）需要完整的 OI runtime_config（包含 languages、checker 与非空 subtasks）和题目支持包（.zip）；当前工作区缺少完整配置，请改用云端自测（Self-Test）或使用 noj-cli problem test 验题";

export const OI_SUPPORT_PACKAGE_REQUIRED_MESSAGE =
  "OI 题目本地容器评测（Track A）需要包含测试数据的题目支持包（.zip），请先提供支持包或改用云端自测（Self-Test）";

export interface TrackASupportPackageLaunchDeps {
  workspaceRoot?: string;
  configuredPath?: string;
  judgeType?: "dual" | "oi";
  runtimeConfig?: Record<string, unknown>;
  pickSupportPackage?: () => Promise<string | undefined>;
  onMissingSupportPackage?: (message: string) => void;
  onMissingOiRuntimeConfig?: (message: string) => void;
  launch: (supportPackagePath?: string) => Promise<void>;
}

/**
 * 轨道 A 启动前解析支持包并校验前置条件：
 * - OI 题必须具备完整的 `OiRuntimeConfig` 与包含测试数据的支持包 `.zip`；
 * - 双容器题必须具备支持包 `.zip`；
 * 未满足时通知用户并中止，绝不调用 `launch` / `runLocalJudgeTrack`。
 */
export async function launchTrackAWithSupportPackage(
  deps: TrackASupportPackageLaunchDeps,
): Promise<boolean> {
  const judgeType = deps.judgeType ?? "dual";
  if (judgeType === "oi" && !isValidOiRuntimeConfig(deps.runtimeConfig)) {
    (deps.onMissingOiRuntimeConfig ?? deps.onMissingSupportPackage)?.(
      OI_TRACK_A_CONFIG_REQUIRED_MESSAGE,
    );
    return false;
  }

  const supportPackagePath = await resolveSupportPackagePath({
    workspaceRoot: deps.workspaceRoot,
    configuredPath: deps.configuredPath,
    pickSupportPackage: deps.pickSupportPackage,
  });
  if (!supportPackagePath) {
    deps.onMissingSupportPackage?.(
      judgeType === "oi"
        ? OI_SUPPORT_PACKAGE_REQUIRED_MESSAGE
        : DUAL_SUPPORT_PACKAGE_REQUIRED_MESSAGE,
    );
    return false;
  }
  await deps.launch(supportPackagePath);
  return true;
}
