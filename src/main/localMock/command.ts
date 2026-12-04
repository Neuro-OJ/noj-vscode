import * as path from "node:path";
import * as vscode from "vscode";
import { logFeedbackSummary } from "../evaluation/reportOutput";
import { openReportWebview } from "../evaluation/reportWebview";
import { readWorkspaceProblemConfig } from "../workspace/config";
import { saveDirtyDocumentsInWorkspace } from "../workspace/documents";
import {
  resolvePythonDocument,
  toDirtyDocumentLike,
  toDirtyDocumentLikes,
} from "../workspace/editor";
import { resolveEffectiveWorkspaceRoot } from "../workspace/target";
import type { WorkflowHost } from "../workspace/targetCommand";
import { preparePythonMockDocuments } from "./documents";
import { isLocalJudgeAvailable, runLocalJudgeTrack } from "./judge";
import { runPythonMockTrack } from "./python";
import {
  inferOiLanguage,
  isValidOiRuntimeConfig,
  loadLocalOiRuntimeConfig,
} from "./runtime";
import { loadMockLlmConfig, startLocalLlmMockServer } from "./server";
import { launchTrackAWithSupportPackage } from "./supportPackage";

/** 本地 Mock 运行与调试（轨道 A：`noj-judge run-local`；轨道 B：零 Docker Python 调试）。 */
export async function runLocalMockCommand(host: WorkflowHost): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    vscode.window.showWarningMessage("请先信任当前工作区，再运行本地 Mock。");
    return;
  }

  const selected = host.getSelectedProblem();
  const effective = await resolveEffectiveWorkspaceRoot({
    workspaceRoot: host.getWorkspaceRoot(),
    candidateWorkspaceRoots: host.getCandidateWorkspaceRoots?.(
      selected?.domainSlug,
      selected?.reference,
    ),
    selectedProblem: selected,
    serverUrl: host.getServerUrl(),
    readWorkspaceConfig: readWorkspaceProblemConfig,
  });
  const workspaceRoot = effective.workspaceRoot;
  const wsConfig = effective.wsConfig;
  const judgeType = wsConfig?.judgeType ?? selected?.judgeType ?? "dual";

  const document = await resolveLocalMockDocument(
    judgeType,
    wsConfig?.entryFile,
    workspaceRoot,
  );
  if (!document) return;

  const config = vscode.workspace.getConfiguration("neuroOj");
  const judgeBinary = config.get<string>("localJudgeBinary", "noj-judge");
  const pythonBinary =
    config.get<string>("pythonBinary")?.trim() ||
    (process.platform === "win32" ? "python" : "python3");
  const judgeAvailable = await isLocalJudgeAvailable(judgeBinary);

  let track: "judge" | "python" = "python";
  if (judgeAvailable) {
    const picked = await vscode.window.showQuickPick(
      [
        {
          label: "轨道 B：零 Docker 本地 Python + Mock LLM 调试",
          description: "快速验证脚本 / .noj/local_eval.py 与 LLM Trace",
          track: "python" as const,
        },
        {
          label: "轨道 A：noj-judge run-local 容器评测",
          description: "调用本地 noj-judge 与 Docker 沙箱",
          track: "judge" as const,
        },
      ],
      { title: "选择本地 Mock 运行轨道" },
    );
    if (!picked) return;
    track = picked.track;
  }

  const runWithSupportPackage = async (
    supportPackagePath?: string,
    runtimeConfig?: Record<string, unknown>,
  ) => {
    let sampleInput: string | undefined;
    if (track === "python") {
      const input = await vscode.window.showInputBox({
        title: "本地 Mock 样例输入（可选）",
        prompt: "直接回车使用空输入（若存在 .noj/local_eval.py 将优先运行）",
        ignoreFocusOut: true,
      });
      if (input === undefined) return;
      sampleInput = input;
    }

    if (track === "python") {
      const prepResult = await preparePythonMockDocuments(
        toDirtyDocumentLike(document),
        workspaceRoot,
        toDirtyDocumentLikes(),
      );
      if (!prepResult.ok) {
        if (prepResult.reason === "untitled") {
          vscode.window.showWarningMessage(
            `当前 Python 文档 ${path.basename(prepResult.fileName)} 尚未保存到磁盘，请先保存文件后再运行本地 Mock`,
          );
        } else {
          vscode.window.showWarningMessage(
            `文件 ${path.basename(prepResult.fileName)} 保存失败或已取消，已中止本地 Mock 运行${prepResult.detail ? `：${prepResult.detail}` : ""}`,
          );
        }
        return;
      }
    } else if (wsConfig?.submissionMode === "artifact" && workspaceRoot) {
      const saveResult = await saveDirtyDocumentsInWorkspace(
        workspaceRoot,
        toDirtyDocumentLikes(),
      );
      if (!saveResult.ok) {
        vscode.window.showWarningMessage(
          `工作区文件 ${path.basename(saveResult.failedFile)} 保存失败或已取消，已中止本地 Mock 打包${saveResult.reason ? `：${saveResult.reason}` : ""}`,
        );
        return;
      }
    }

    const mockConfig = await loadMockLlmConfig(workspaceRoot);
    const mockServer = await startLocalLlmMockServer(mockConfig);
    const title = wsConfig
      ? `${wsConfig.reference}（本地 Mock）`
      : path.basename(document.fileName);

    try {
      const feedback = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Neuro OJ 本地 Mock · ${title}`,
        },
        async () => {
          if (track === "judge") {
            return await runLocalJudgeTrack({
              binary: judgeBinary,
              title,
              code: document.getText(),
              fileName: path.basename(document.fileName),
              workspaceRoot,
              submissionMode: wsConfig?.submissionMode ?? "code",
              judgeType,
              supportPackagePath,
              runtimeConfig,
              mockServer,
            });
          }
          return await runPythonMockTrack({
            pythonBinary,
            title,
            entryFilePath: document.fileName,
            workspaceRoot,
            sampleInput,
            mockServer,
          });
        },
      );

      logFeedbackSummary(host.output, "LocalMock", feedback);
      openReportWebview(feedback, workspaceRoot);
    } catch (error) {
      await host.handleError("LocalMock", "本地 Mock 运行失败", error);
    } finally {
      await mockServer.close().catch(() => {});
    }
  };

  if (track === "judge") {
    let oiRuntimeConfig: Record<string, unknown> | undefined;
    if (judgeType === "oi") {
      oiRuntimeConfig = await loadLocalOiRuntimeConfig(workspaceRoot, wsConfig);
      if (!oiRuntimeConfig) {
        const domainSlug = wsConfig?.domainSlug ?? selected?.domainSlug;
        const reference = wsConfig?.reference ?? selected?.reference;
        if (domainSlug && reference) {
          try {
            const detail = await host
              .getApi()
              .domainProblem(domainSlug, reference);
            if (isValidOiRuntimeConfig(detail.content?.runtime_config)) {
              oiRuntimeConfig = detail.content.runtime_config;
            }
          } catch {
            // 离线或无权限读取题目详情时交由下方守卫统一提示
          }
        }
      }
      if (isValidOiRuntimeConfig(oiRuntimeConfig)) {
        const oiLang = inferOiLanguage(path.basename(document.fileName));
        if (!oiLang || !oiRuntimeConfig.languages.includes(oiLang)) {
          vscode.window.showWarningMessage(
            `OI 题目本地容器评测（Track A）仅支持 ${oiRuntimeConfig.languages.join("/")} 源码文件，当前文件 ${path.basename(document.fileName)} 不受支持`,
          );
          return;
        }
      }
    }

    await launchTrackAWithSupportPackage({
      workspaceRoot,
      configuredPath: wsConfig?.supportPackagePath,
      judgeType,
      runtimeConfig: oiRuntimeConfig,
      pickSupportPackage: async () => {
        const uris = await vscode.window.showOpenDialog({
          canSelectFiles: true,
          canSelectFolders: false,
          canSelectMany: false,
          openLabel: "选择题目支持包 (.zip)",
          filters: { "题目支持包 (ZIP)": ["zip"] },
        });
        return uris?.[0]?.fsPath;
      },
      onMissingSupportPackage: (message) => {
        vscode.window.showWarningMessage(message);
      },
      onMissingOiRuntimeConfig: (message) => {
        vscode.window.showWarningMessage(message);
      },
      launch: (pkgPath) => runWithSupportPackage(pkgPath, oiRuntimeConfig),
    });
    return;
  }

  await runWithSupportPackage();
}

async function resolveLocalMockDocument(
  judgeType: "dual" | "oi",
  preferredEntry?: string,
  workspaceRoot?: string,
): Promise<vscode.TextDocument | undefined> {
  if (judgeType !== "oi") {
    return await resolvePythonDocument(preferredEntry, workspaceRoot);
  }
  const active = vscode.window.activeTextEditor?.document;
  if (
    active &&
    (inferOiLanguage(path.basename(active.fileName)) !== undefined ||
      active.languageId === "python" ||
      active.fileName.toLowerCase().endsWith(".py"))
  ) {
    return active;
  }
  const pattern = workspaceRoot
    ? new vscode.RelativePattern(
        workspaceRoot,
        preferredEntry || "**/*.{c,cc,cpp,cxx,py}",
      )
    : preferredEntry || "**/*.{c,cc,cpp,cxx,py}";
  const files = await vscode.workspace.findFiles(
    pattern,
    "**/{node_modules,.git,.venv,venv}/**",
    2,
  );
  if (files.length >= 1) {
    const document = await vscode.workspace.openTextDocument(files[0]);
    await vscode.window.showTextDocument(document);
    return document;
  }
  return await resolvePythonDocument(preferredEntry, workspaceRoot);
}
