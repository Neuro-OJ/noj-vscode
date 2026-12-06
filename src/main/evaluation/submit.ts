import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { ApiError, type NeuroOjApi } from "../api/client";
import type { SubmissionDetail } from "../types";
import { messageOf, writeLog } from "../ui/messages";
import { inferEntryFile } from "../workspace/config";
import {
  saveDirtyDocumentsInWorkspace,
  saveDocumentIfDirty,
} from "../workspace/documents";
import {
  resolvePythonDocument,
  toDirtyDocumentLikes,
} from "../workspace/editor";
import type { ResolvedTarget } from "../workspace/target";
import {
  type WorkflowHost,
  resolveTargetProblem,
} from "../workspace/targetCommand";
import { packWorkspaceZip } from "../workspace/zipBuilder";
import { buildSubmissionFeedback } from "./feedbackAdapter";
import { pollSubmission } from "./polling";
import { buildSubmissionReportView } from "./reportData";
import { openReportWebview } from "./reportWebview";
import {
  isSupportedPredictionFile,
  PREDICTION_FILE_EXTENSIONS,
  resolvePredictionFile,
  resolveSubmissionTransportMode,
} from "./submissionFiles";
import {
  DEFAULT_SUBMISSION_REPORT_RETENTION,
  saveSubmissionReport,
} from "./submissionReports";

let zipPreparationInProgress = false;

/** 统一提交流程：按题目模式分别支持单文件代码、多文件 ZIP 产物与单文件预测结果提交，并展示可视化报告。 */
export async function runSubmitCommand(
  host: WorkflowHost,
  reportDirectory: string,
): Promise<void> {
  if (!(await host.ensureAuthenticated())) return;
  const api = host.getApi();
  const serverUrl = host.getServerUrl();
  const sessionRevision = api.sessionRevision;
  const target = await resolveTargetProblem(host);
  if (!target) return;

  const workspaceRoot = target.workspaceRoot ?? host.getWorkspaceRoot();
  const mode = resolveSubmissionTransportMode(target.submissionMode);

  let zipBundle: { buffer: Buffer; files: string[] } | undefined;
  let document: vscode.TextDocument | undefined;
  let predictionFile: { fileName: string; buffer: Buffer } | undefined;

  if (mode === "zip") {
    if (zipPreparationInProgress) {
      vscode.window.showWarningMessage("已有 ZIP 提交正在准备或等待确认。");
      return;
    }
    if (!workspaceRoot) {
      vscode.window.showWarningMessage("提交多文件 ZIP 包需要先打开工作区目录");
      return;
    }
    zipPreparationInProgress = true;
    try {
      const saveResult = await saveDirtyDocumentsInWorkspace(
        workspaceRoot,
        toDirtyDocumentLikes(),
      );
      if (!saveResult.ok) {
        vscode.window.showWarningMessage(
          `工作区文件 ${path.basename(saveResult.failedFile)} 保存失败或已取消，已中止 ZIP 打包提交${saveResult.reason ? `：${saveResult.reason}` : ""}`,
        );
        return;
      }
      try {
        zipBundle = await packWorkspaceZip(workspaceRoot);
      } catch (error) {
        await host.handleError("Submit", "ZIP 打包失败", error);
        return;
      }
      writeLog(
        host.output,
        "info",
        "Submit",
        `ZIP 文件清单 · ${target.reference}`,
      );
      for (const file of zipBundle.files) {
        writeLog(host.output, "info", "Submit", JSON.stringify(file));
      }
      host.output.show(true);
      const confirmZip = await vscode.window.showInformationMessage(
        `请在 Neuro OJ 输出面板核对文件清单。提交 ${zipBundle.files.length} 个文件（${(zipBundle.buffer.length / 1024).toFixed(1)} KiB）到 ${target.reference}？`,
        "提交评测",
      );
      if (confirmZip !== "提交评测") return;
    } finally {
      zipPreparationInProgress = false;
    }
  } else if (mode === "prediction") {
    const activeUri = vscode.window.activeTextEditor?.document.uri;
    const documents = toDirtyDocumentLikes();
    const resolvedPath = await resolvePredictionFile({
      workspaceRoot,
      configuredEntryFile: target.entryFile ?? inferEntryFile("prediction"),
      activeFilePath:
        activeUri?.scheme === "file" ? activeUri.fsPath : undefined,
      documents,
      workspacePredictionFiles: async () => {
        if (!workspaceRoot) return [];
        const extPattern = PREDICTION_FILE_EXTENSIONS.map((ext) =>
          ext.slice(1),
        ).join(",");
        const uris = await vscode.workspace.findFiles(
          new vscode.RelativePattern(workspaceRoot, `**/*.{${extPattern}}`),
          "**/{node_modules,.git,.venv,venv,.noj}/**",
          30,
        );
        return uris.map((uri) => uri.fsPath);
      },
      pickFromList: async (candidates) => {
        const items: Array<{
          label: string;
          description?: string;
          value: string;
        }> = candidates.map((filePath) => ({
          label: workspaceRoot
            ? path.relative(workspaceRoot, filePath) || path.basename(filePath)
            : path.basename(filePath),
          description: filePath,
          value: filePath,
        }));
        items.push({
          label: "选择其他本地数据文件…",
          description: "通过系统文件选择器选择单个预测结果文件",
          value: "browse",
        });
        const picked = await vscode.window.showQuickPick(items, {
          title: `选择预测结果文件 · ${target.reference}`,
        });
        return picked?.value;
      },
      browseSingleFile: async () => {
        const uris = await vscode.window.showOpenDialog({
          canSelectFiles: true,
          canSelectFolders: false,
          canSelectMany: false,
          openLabel: "选择预测结果文件",
          filters: {
            预测数据文件: PREDICTION_FILE_EXTENSIONS.map((ext) => ext.slice(1)),
          },
        });
        return uris?.[0]?.fsPath;
      },
    });
    if (!resolvedPath) {
      vscode.window.showWarningMessage(
        "未选择预测结果文件，请准备或选择支持的单文件（如 predictions.csv / .jsonl / .npy）",
      );
      return;
    }
    if (!isSupportedPredictionFile(resolvedPath)) {
      vscode.window.showWarningMessage(
        `不支持的预测文件格式：${path.basename(resolvedPath)}（支持 ${PREDICTION_FILE_EXTENSIONS.join(" / ")}）`,
      );
      return;
    }

    const saveResult = await saveDocumentIfDirty(resolvedPath, documents);
    if (!saveResult.ok) {
      vscode.window.showWarningMessage(
        `预测文件 ${path.basename(saveResult.failedFile)} 保存失败或已取消，已中止提交${saveResult.reason ? `：${saveResult.reason}` : ""}`,
      );
      return;
    }

    let buffer: Buffer;
    try {
      buffer = await fs.readFile(resolvedPath);
    } catch (error) {
      await host.handleError(
        "Submit",
        `读取预测文件 ${path.basename(resolvedPath)} 失败`,
        error,
      );
      return;
    }
    if (buffer.length === 0) {
      vscode.window.showWarningMessage(
        `预测文件 ${path.basename(resolvedPath)} 为空，未提交`,
      );
      return;
    }
    const fileName = path.basename(resolvedPath);
    const confirmPred = await vscode.window.showInformationMessage(
      `提交预测文件 ${fileName}（${(buffer.length / 1024).toFixed(1)} KiB）到 ${target.reference} ${target.title}？`,
      { modal: true },
      "提交评测",
    );
    if (confirmPred !== "提交评测") return;
    predictionFile = { fileName, buffer };
  } else {
    document = await resolvePythonDocument(target.entryFile, workspaceRoot);
    if (!document) return;
    if (!document.getText().trim()) {
      vscode.window.showWarningMessage("当前 Python 文件为空，未提交");
      return;
    }
    const confirmCode = await vscode.window.showInformationMessage(
      `提交 ${path.basename(document.fileName)} 到 ${target.reference} ${target.title}？`,
      { modal: true },
      "提交评测",
    );
    if (confirmCode !== "提交评测") return;
  }

  try {
    const config = vscode.workspace.getConfiguration("neuroOj");
    const { detail, submissionId } = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Neuro OJ · ${target.reference}`,
        cancellable: true,
      },
      async (progress, cancellation) => {
        if (host.getApi() !== api || api.sessionRevision !== sessionRevision) {
          throw new Error("服务器或登录状态已变化，请重新确认后提交。");
        }
        progress.report({ message: "正在上传…" });
        const created =
          mode === "zip" && zipBundle
            ? await api.submitDomainArtifact(
                target.domainSlug,
                target.reference,
                zipBundle.buffer,
                `${target.reference.replace(/:/g, "-")}.zip`,
                target.versionId,
              )
            : mode === "prediction" && predictionFile
              ? await api.submitDomainPrediction(
                  target.domainSlug,
                  target.reference,
                  predictionFile.buffer,
                  predictionFile.fileName,
                  target.versionId,
                )
              : await api.submitDomainCode(
                  target.domainSlug,
                  target.reference,
                  document!.getText(),
                  path.basename(document!.fileName),
                  target.versionId,
                );

        writeLog(
          host.output,
          "info",
          "Submit",
          `已提交 ${target.reference}（提交编号：${created.public_id ?? created.id}）`,
        );

        const detail = await pollSubmission(
          () => api.domainSubmission(target.domainSlug, created.id),
          {
            intervalMs: config.get<number>("pollIntervalSeconds", 2) * 1000,
            timeoutMs: config.get<number>("pollTimeoutSeconds", 180) * 1000,
            isCancelled: () => cancellation.isCancellationRequested,
            onUpdate: (current) => {
              const queue =
                current.queue_position == null
                  ? ""
                  : `，队列第 ${current.queue_position} 位`;
              progress.report({
                message: `${statusLabel(current.status)}${queue}`,
              });
            },
          },
        );
        return { detail, submissionId: created.public_id ?? created.id };
      },
    );

    await showSubmissionResult(host, target, detail, {
      api,
      serverUrl,
      submissionId,
      directory: reportDirectory,
      retention: vscode.workspace
        .getConfiguration("neuroOj")
        .get<number>(
          "submissionReportRetention",
          DEFAULT_SUBMISSION_REPORT_RETENTION,
        ),
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      vscode.window.showWarningMessage(
        "作答版本已变化，当前文件保留。请刷新并重新选择题目，确认新题面后再次提交。",
      );
    }
    await host.handleError("Submit", "提交或评测失败", error);
  }
}

async function showSubmissionResult(
  host: WorkflowHost,
  target: ResolvedTarget,
  detail: SubmissionDetail,
  {
    api,
    serverUrl,
    submissionId,
    directory,
    retention,
  }: {
    api: NeuroOjApi;
    serverUrl: string;
    submissionId: string;
    directory: string;
    retention: number;
  },
): Promise<void> {
  const rawFeedback =
    detail.result_visibility === "hidden"
      ? null
      : await api
          .domainSubmissionFeedback(target.domainSlug, detail.id)
          .catch(() => null);
  const feedback = buildSubmissionFeedback(
    `${target.reference} ${target.title}`,
    detail,
    rawFeedback,
  );
  let filePath: string | undefined;
  try {
    const saved = await saveSubmissionReport(
      directory,
      {
        serverUrl,
        submissionId: detail.public_id ?? submissionId,
        domainSlug: target.domainSlug,
        reference: target.reference,
        versionId: target.versionId,
        feedback,
      },
      retention,
    );
    filePath = saved.filePath;
    if (saved.cleanupError) {
      writeLog(
        host.output,
        "warn",
        "Submit",
        `清理旧结果文件失败：${messageOf(saved.cleanupError)}`,
      );
    }
  } catch (error) {
    writeLog(
      host.output,
      "warn",
      "Submit",
      `保存结果文件失败：${messageOf(error)}`,
    );
  }

  const isError = !feedback.hidden && detail.status === "error";
  const summary = feedback.hidden
    ? "已受理，结果按比赛规则暂未公开"
    : isError
      ? "评测失败"
      : feedback.score === null
        ? "评测完成"
        : `评测完成，得分 ${feedback.score.toFixed(2)} 分`;
  writeLog(
    host.output,
    isError ? "error" : "info",
    "Submit",
    filePath ? `${summary} · 结果文件 ${filePath}` : summary,
  );
  const actions = filePath ? ["打开结果文件"] : [];
  const notification = isError
    ? vscode.window.showErrorMessage(`Neuro OJ：${summary}`, ...actions)
    : vscode.window.showInformationMessage(`Neuro OJ：${summary}`, ...actions);
  void Promise.resolve(notification)
    .then(async (action) => {
      if (action === "打开结果文件" && filePath) {
        await vscode.window.showTextDocument(vscode.Uri.file(filePath), {
          preview: true,
        });
      }
    })
    .catch((error) => {
      void vscode.window.showWarningMessage(
        `无法打开提交结果文件：${messageOf(error)}`,
      );
    });
  try {
    openReportWebview(
      buildSubmissionReportView(feedback, detail, rawFeedback),
      target.workspaceRoot ?? host.getWorkspaceRoot(),
    );
  } catch (error) {
    writeLog(
      host.output,
      "warn",
      "Submit",
      `打开可视化报告失败：${messageOf(error)}`,
    );
  }
}

function statusLabel(status: SubmissionDetail["status"]): string {
  if (status === undefined) return "已受理";
  return {
    pending: "等待评测",
    judging: "评测中",
    finished: "评测完成",
    error: "评测错误",
  }[status];
}
