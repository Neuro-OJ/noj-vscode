import * as path from "node:path";
import type {
  Problem,
  SelectedProblem,
  WorkspaceProblemConfig,
} from "../types";
import {
  inferEntryFile,
  isMatchingWorkspaceServer,
  normalizeServerUrlForComparison,
} from "./config";

export interface ResolvedTarget {
  domainSlug: string;
  reference: string;
  title: string;
  versionId: string;
  version: number | null;
  submissionMode: "code" | "artifact" | "prediction";
  judgeType: "dual" | "oi";
  entryFile?: string;
  workspaceRoot?: string;
}

export interface TargetProblemResolutionDeps {
  workspaceRoot?: string;
  candidateWorkspaceRoots?: readonly string[];
  getRememberedWorkspaceRoot?(
    domainSlug: string,
    reference: string,
  ): string | undefined;
  selectedProblem?: SelectedProblem;
  problemArg?: Problem;
  serverUrl?: string;
  selectProblem(problem?: Problem): Promise<SelectedProblem | undefined>;
  readWorkspaceConfig(
    rootDir: string,
  ): Promise<WorkspaceProblemConfig | undefined>;
  writeWorkspaceConfig(
    rootDir: string,
    config: WorkspaceProblemConfig,
  ): Promise<string>;
  onConfigWarning?(message: string): void;
}

export interface EffectiveWorkspaceResolutionDeps {
  workspaceRoot?: string;
  candidateWorkspaceRoots?: readonly string[];
  selectedProblem?: SelectedProblem;
  serverUrl?: string;
  readWorkspaceConfig(
    rootDir: string,
  ): Promise<WorkspaceProblemConfig | undefined>;
  onConfigWarning?(message: string): void;
}

function matchesProblemConfig(
  wsConfig: WorkspaceProblemConfig,
  domainSlug: string | undefined,
  reference: string | undefined,
  serverUrl?: string,
): boolean {
  if (!isMatchingWorkspaceServer(wsConfig.serverUrl, serverUrl)) return false;
  if (!reference || wsConfig.reference !== reference) return false;
  if (domainSlug && wsConfig.domainSlug !== domainSlug) return false;
  return true;
}

function formatServerMismatchMessage(
  bindingServerUrl: string,
  currentServerUrl: string,
): string {
  return `当前工作区绑定的是服务器 ${bindingServerUrl}，与当前服务器 ${currentServerUrl} 不一致；已忽略旧绑定，请重新选择或初始化题目`;
}

function uniqueWorkspacePaths(
  paths: readonly (string | undefined)[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of paths) {
    if (!item) continue;
    const resolved = path.resolve(item);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(item);
  }
  return out;
}

async function readWorkspaceConfigSafely(
  rootDir: string,
  readWorkspaceConfig: (
    rootDir: string,
  ) => Promise<WorkspaceProblemConfig | undefined>,
  onConfigWarning?: (message: string) => void,
): Promise<WorkspaceProblemConfig | undefined> {
  try {
    return await readWorkspaceConfig(rootDir);
  } catch (error) {
    onConfigWarning?.(error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

/**
 * 解析当前题目对应的有效工作区根目录：
 * 若默认工作区目录（目录 A）下没有匹配所选题目的 `.noj/problem.json`，
 * 则依次检查候选/已初始化目录（目录 B），匹配成功时返回目录 B，避免误操作目录 A。
 */
export async function resolveEffectiveWorkspaceRoot(
  deps: EffectiveWorkspaceResolutionDeps,
): Promise<{ workspaceRoot?: string; wsConfig?: WorkspaceProblemConfig }> {
  const defaultConfig = deps.workspaceRoot
    ? await readWorkspaceConfigSafely(
        deps.workspaceRoot,
        deps.readWorkspaceConfig,
        deps.onConfigWarning,
      )
    : undefined;

  const selected = deps.selectedProblem;
  if (selected?.reference) {
    if (
      defaultConfig &&
      matchesProblemConfig(
        defaultConfig,
        selected.domainSlug,
        selected.reference,
        deps.serverUrl,
      )
    ) {
      return { workspaceRoot: deps.workspaceRoot, wsConfig: defaultConfig };
    }
    const candidates = uniqueWorkspacePaths(
      deps.candidateWorkspaceRoots ?? [],
    ).filter(
      (dir) =>
        !deps.workspaceRoot ||
        path.resolve(dir) !== path.resolve(deps.workspaceRoot),
    );
    for (const candidate of candidates) {
      const cfg = await readWorkspaceConfigSafely(
        candidate,
        deps.readWorkspaceConfig,
        deps.onConfigWarning,
      );
      if (
        cfg &&
        matchesProblemConfig(
          cfg,
          selected.domainSlug,
          selected.reference,
          deps.serverUrl,
        )
      ) {
        return { workspaceRoot: candidate, wsConfig: cfg };
      }
    }
    if (
      defaultConfig &&
      !matchesProblemConfig(
        defaultConfig,
        selected.domainSlug,
        selected.reference,
        deps.serverUrl,
      )
    ) {
      return { workspaceRoot: deps.workspaceRoot, wsConfig: undefined };
    }
    return { workspaceRoot: deps.workspaceRoot, wsConfig: defaultConfig };
  }

  if (
    defaultConfig &&
    isMatchingWorkspaceServer(defaultConfig.serverUrl, deps.serverUrl)
  ) {
    return { workspaceRoot: deps.workspaceRoot, wsConfig: defaultConfig };
  }
  for (const candidate of uniqueWorkspacePaths(
    deps.candidateWorkspaceRoots ?? [],
  )) {
    const cfg = await readWorkspaceConfigSafely(
      candidate,
      deps.readWorkspaceConfig,
      deps.onConfigWarning,
    );
    if (cfg && isMatchingWorkspaceServer(cfg.serverUrl, deps.serverUrl)) {
      return { workspaceRoot: candidate, wsConfig: cfg };
    }
  }
  if (
    defaultConfig &&
    deps.serverUrl &&
    !isMatchingWorkspaceServer(defaultConfig.serverUrl, deps.serverUrl)
  ) {
    deps.onConfigWarning?.(
      formatServerMismatchMessage(
        defaultConfig.serverUrl,
        normalizeServerUrlForComparison(deps.serverUrl) ?? deps.serverUrl,
      ),
    );
  }
  return { workspaceRoot: deps.workspaceRoot, wsConfig: undefined };
}

function buildUpdatedWorkspaceConfig(
  wsConfig: WorkspaceProblemConfig,
  selected: SelectedProblem,
  serverUrl?: string,
): WorkspaceProblemConfig | undefined {
  if (!selected.reference || !selected.versionId) return undefined;
  if (!isMatchingWorkspaceServer(wsConfig.serverUrl, serverUrl)) {
    return undefined;
  }
  if (
    wsConfig.reference !== selected.reference ||
    (selected.domainSlug && wsConfig.domainSlug !== selected.domainSlug)
  ) {
    return undefined;
  }

  const nextServerUrl =
    normalizeServerUrlForComparison(serverUrl) || wsConfig.serverUrl;
  const nextDomainSlug = selected.domainSlug ?? wsConfig.domainSlug;
  const nextMode = selected.submissionMode ?? wsConfig.submissionMode;
  const nextJudgeType = selected.judgeType ?? wsConfig.judgeType;
  const nextVersion = selected.version ?? wsConfig.version;
  const nextEntryFile =
    nextMode !== wsConfig.submissionMode &&
    wsConfig.entryFile === inferEntryFile(wsConfig.submissionMode)
      ? inferEntryFile(nextMode)
      : wsConfig.entryFile;

  const changed =
    wsConfig.serverUrl !== nextServerUrl ||
    wsConfig.domainSlug !== nextDomainSlug ||
    wsConfig.versionId !== selected.versionId ||
    wsConfig.version !== nextVersion ||
    wsConfig.submissionMode !== nextMode ||
    wsConfig.judgeType !== nextJudgeType ||
    wsConfig.entryFile !== nextEntryFile;

  if (!changed) return wsConfig;

  return {
    serverUrl: nextServerUrl,
    domainSlug: nextDomainSlug,
    reference: wsConfig.reference,
    versionId: selected.versionId,
    version: nextVersion,
    entryFile: nextEntryFile,
    submissionMode: nextMode,
    judgeType: nextJudgeType,
    ...(wsConfig.supportPackagePath
      ? { supportPackagePath: wsConfig.supportPackagePath }
      : {}),
    ...(wsConfig.runtimeConfig
      ? { runtimeConfig: wsConfig.runtimeConfig }
      : {}),
  };
}

/**
 * 解析目标题目与作答版本：
 * 若用户显式重新选题更新了 `SelectedProblem.versionId`，则优先采用新版本并同步写回 `.noj/problem.json`；
 * 当默认工作区目录（目录 A）未绑定当前题目时，自动回退到已初始化匹配该题目的候选目录（目录 B）。
 */
export async function resolveTargetWithWorkspace(
  deps: TargetProblemResolutionDeps,
): Promise<ResolvedTarget | undefined> {
  const candidatesFor = (selected?: SelectedProblem): string[] =>
    uniqueWorkspacePaths([
      selected?.domainSlug && selected.reference
        ? deps.getRememberedWorkspaceRoot?.(
            selected.domainSlug,
            selected.reference,
          )
        : undefined,
      ...(deps.candidateWorkspaceRoots ?? []),
    ]);

  const syncIfBound = async (
    selected: SelectedProblem,
    targetRoot?: string,
    existingWsConfig?: WorkspaceProblemConfig,
  ): Promise<{ entryFile?: string; workspaceRoot?: string }> => {
    const effective =
      targetRoot && existingWsConfig
        ? { workspaceRoot: targetRoot, wsConfig: existingWsConfig }
        : await resolveEffectiveWorkspaceRoot({
            workspaceRoot: deps.workspaceRoot,
            candidateWorkspaceRoots: candidatesFor(selected),
            selectedProblem: selected,
            serverUrl: deps.serverUrl,
            readWorkspaceConfig: deps.readWorkspaceConfig,
            onConfigWarning: deps.onConfigWarning,
          });
    if (!effective.workspaceRoot || !effective.wsConfig) {
      return {};
    }
    try {
      const nextConfig = buildUpdatedWorkspaceConfig(
        effective.wsConfig,
        selected,
        deps.serverUrl,
      );
      if (!nextConfig) return { workspaceRoot: effective.workspaceRoot };
      if (nextConfig !== effective.wsConfig) {
        await deps.writeWorkspaceConfig(effective.workspaceRoot, nextConfig);
      }
      return {
        entryFile: nextConfig.entryFile,
        workspaceRoot: effective.workspaceRoot,
      };
    } catch (error) {
      deps.onConfigWarning?.(
        error instanceof Error ? error.message : String(error),
      );
      return {
        entryFile: effective.wsConfig.entryFile,
        workspaceRoot: effective.workspaceRoot,
      };
    }
  };

  if (deps.problemArg) {
    const picked = await deps.selectProblem(deps.problemArg);
    if (!picked?.domainSlug || !picked.reference || !picked.versionId) {
      return undefined;
    }
    const bound = await syncIfBound(picked);
    return {
      domainSlug: picked.domainSlug,
      reference: picked.reference,
      title: picked.title,
      versionId: picked.versionId,
      version: picked.version,
      submissionMode: picked.submissionMode ?? "code",
      judgeType: picked.judgeType ?? "dual",
      entryFile: bound.entryFile,
      workspaceRoot: bound.workspaceRoot,
    };
  }

  const effective = await resolveEffectiveWorkspaceRoot({
    workspaceRoot: deps.workspaceRoot,
    candidateWorkspaceRoots: candidatesFor(deps.selectedProblem),
    selectedProblem: deps.selectedProblem,
    serverUrl: deps.serverUrl,
    readWorkspaceConfig: deps.readWorkspaceConfig,
    onConfigWarning: deps.onConfigWarning,
  });

  if (
    effective.wsConfig &&
    isMatchingWorkspaceServer(effective.wsConfig.serverUrl, deps.serverUrl)
  ) {
    const wsConfig = effective.wsConfig;
    const selected = deps.selectedProblem;
    if (!selected) {
      return {
        domainSlug: wsConfig.domainSlug,
        reference: wsConfig.reference,
        title: wsConfig.reference,
        versionId: wsConfig.versionId,
        version: wsConfig.version,
        submissionMode: wsConfig.submissionMode,
        judgeType: wsConfig.judgeType,
        entryFile: wsConfig.entryFile,
        workspaceRoot: effective.workspaceRoot,
      };
    }

    if (
      matchesProblemConfig(
        wsConfig,
        selected.domainSlug,
        selected.reference,
        deps.serverUrl,
      )
    ) {
      if (selected.versionId && selected.versionId !== wsConfig.versionId) {
        const synced = await syncIfBound(
          selected,
          effective.workspaceRoot,
          wsConfig,
        );
        return {
          domainSlug: selected.domainSlug ?? wsConfig.domainSlug,
          reference: wsConfig.reference,
          title: selected.title || wsConfig.reference,
          versionId: selected.versionId,
          version: selected.version ?? wsConfig.version,
          submissionMode: selected.submissionMode ?? wsConfig.submissionMode,
          judgeType: selected.judgeType ?? wsConfig.judgeType,
          entryFile: synced.entryFile ?? wsConfig.entryFile,
          workspaceRoot: synced.workspaceRoot ?? effective.workspaceRoot,
        };
      }
      return {
        domainSlug: wsConfig.domainSlug,
        reference: wsConfig.reference,
        title: selected.title || wsConfig.reference,
        versionId: wsConfig.versionId,
        version: wsConfig.version,
        submissionMode: wsConfig.submissionMode,
        judgeType: wsConfig.judgeType,
        entryFile: wsConfig.entryFile,
        workspaceRoot: effective.workspaceRoot,
      };
    }
  }

  let selected = deps.selectedProblem;
  if (!selected) {
    selected = await deps.selectProblem();
  }
  if (!selected?.domainSlug || !selected.reference || !selected.versionId) {
    return undefined;
  }
  const bound = await syncIfBound(selected);
  return {
    domainSlug: selected.domainSlug,
    reference: selected.reference,
    title: selected.title,
    versionId: selected.versionId,
    version: selected.version,
    submissionMode: selected.submissionMode ?? "code",
    judgeType: selected.judgeType ?? "dual",
    entryFile: bound.entryFile,
    workspaceRoot: bound.workspaceRoot,
  };
}
