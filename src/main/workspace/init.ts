import * as path from "node:path";
import * as vscode from "vscode";
import { ApiError } from "../api/client";
import type { Problem } from "../types";
import {
  inferEntryFile,
  initProblemWorkspace,
  readWorkspaceProblemConfig,
} from "./config";
import { type WorkflowHost, resolveTargetProblem } from "./targetCommand";

/** 初始化本地题目工作区：落盘 `.noj/problem.json`、`.nojignore` 与模板文件。 */
export async function runInitWorkspace(
  host: WorkflowHost,
  problemArg?: Problem,
): Promise<void> {
  if (!(await host.ensureAuthenticated())) return;
  const target = await resolveTargetProblem(host, problemArg);
  if (!target) return;

  const existingRoot = host.getWorkspaceRoot();
  let targetDir = existingRoot;
  if (existingRoot) {
    const pick = await vscode.window.showQuickPick(
      [
        {
          label: "使用当前工作区目录",
          description: existingRoot,
          useCurrent: true,
        },
        {
          label: "选择其他目录…",
          description: "通过系统目录选择器指定工作区路径",
          useCurrent: false,
        },
      ],
      { title: `初始化题目工作区：${target.reference}` },
    );
    if (!pick) return;
    if (!pick.useCurrent) targetDir = undefined;
  }

  if (!targetDir) {
    const uris = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: "初始化 Neuro OJ 工作区",
    });
    if (!uris || uris.length === 0) return;
    targetDir = uris[0].fsPath;
  }

  try {
    const api = host.getApi();
    const detail = await api.domainProblem(target.domainSlug, target.reference);
    const rawMode =
      detail.submission_mode ?? detail.content.submission_mode ?? "code";
    const submissionMode =
      rawMode === "artifact" || rawMode === "prediction" ? rawMode : "code";
    const judgeType =
      detail.judge_type === "oi" || detail.content.judge_type === "oi"
        ? "oi"
        : "dual";
    const entryFile = inferEntryFile(submissionMode);

    let templateContent: string | null = null;
    try {
      const tpl = await api.domainTemplate(
        target.domainSlug,
        target.reference,
        detail.version_id,
      );
      templateContent = tpl.template_content;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) {
        throw error;
      }
    }

    const prevConfig = await readWorkspaceProblemConfig(targetDir).catch(
      () => undefined,
    );
    const preservedSupportPackage =
      prevConfig &&
      prevConfig.reference === target.reference &&
      prevConfig.domainSlug === target.domainSlug
        ? prevConfig.supportPackagePath
        : undefined;

    const result = await initProblemWorkspace(
      targetDir,
      {
        serverUrl: host.getServerUrl(),
        domainSlug: target.domainSlug,
        reference: target.reference,
        versionId: detail.version_id,
        version: detail.version,
        entryFile,
        submissionMode,
        judgeType,
        ...(preservedSupportPackage
          ? { supportPackagePath: preservedSupportPackage }
          : {}),
      },
      templateContent,
    );

    await host.rememberInitializedWorkspace?.(
      targetDir,
      target.domainSlug,
      target.reference,
    );
    if (
      !existingRoot ||
      path.resolve(targetDir) !== path.resolve(existingRoot)
    ) {
      await host.activateWorkspaceFolder?.(targetDir);
    }

    const existingSelected = host.getSelectedProblem();
    if (
      host.updateSelectedProblem &&
      existingSelected?.reference === target.reference &&
      (!existingSelected.domainSlug ||
        existingSelected.domainSlug === target.domainSlug)
    ) {
      await host.updateSelectedProblem({
        ...existingSelected,
        domainSlug: target.domainSlug,
        reference: target.reference,
        versionId: detail.version_id,
        version: detail.version,
        submissionMode,
        judgeType,
      });
    }

    const doc = await vscode.workspace.openTextDocument(
      vscode.Uri.file(result.entryPath),
    );
    await vscode.window.showTextDocument(doc);
    vscode.window.showInformationMessage(
      `已初始化 Neuro OJ 工作区：${target.reference}（V${detail.version}）`,
    );
  } catch (error) {
    await host.handleError("Workspace", "初始化工作区失败", error);
  }
}
