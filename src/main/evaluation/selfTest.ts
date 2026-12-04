import * as path from "node:path";
import * as vscode from "vscode";
import type { SelfTestCaseInput } from "../types";
import { writeLog } from "../ui/messages";
import { resolvePythonDocument } from "../workspace/editor";
import {
  type WorkflowHost,
  resolveTargetProblem,
} from "../workspace/targetCommand";
import { buildSelfTestFeedback } from "./feedbackAdapter";
import { pollSelfTest } from "./polling";
import { logFeedbackSummary } from "./reportOutput";
import { openReportWebview } from "./reportWebview";
import {
  buildCustomSelfTestCases,
  getUnsupportedCloudSelfTestMessage,
  supportsCustomSelfTestCases,
} from "./selfTestCases";

/** 发起云端 Self-Test 并展示可视化评测报告。 */
export async function runSelfTestCommand(host: WorkflowHost): Promise<void> {
  if (!(await host.ensureAuthenticated())) return;
  const target = await resolveTargetProblem(host);
  if (!target) return;

  const unsupportedSelfTestMsg = getUnsupportedCloudSelfTestMessage(
    target.submissionMode,
  );
  if (unsupportedSelfTestMsg) {
    vscode.window.showWarningMessage(unsupportedSelfTestMsg);
    return;
  }

  const workspaceRoot = target.workspaceRoot ?? host.getWorkspaceRoot();
  const document = await resolvePythonDocument(target.entryFile, workspaceRoot);
  if (!document) return;
  const code = document.getText();
  if (!code.trim()) {
    vscode.window.showWarningMessage("当前 Python 文件为空，未发起自测");
    return;
  }

  let cases: SelfTestCaseInput[] | undefined;
  if (supportsCustomSelfTestCases(target.judgeType)) {
    const modePick = await vscode.window.showQuickPick(
      [
        { label: "使用默认样例", custom: false },
        { label: "自定义输入", custom: true },
      ],
      { title: `Neuro OJ Self-Test · ${target.reference}` },
    );
    if (!modePick) return;

    if (modePick.custom) {
      const sample = await vscode.window.showInputBox({
        title: "自定义自测输入",
        prompt: "输入测试数据（stdin）",
        ignoreFocusOut: true,
      });
      if (sample === undefined) return;
      cases = buildCustomSelfTestCases([sample]);
    }
  }

  try {
    const api = host.getApi();
    const config = vscode.workspace.getConfiguration("neuroOj");
    const detail = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Neuro OJ Self-Test · ${target.reference}`,
        cancellable: true,
      },
      async (progress, cancellation) => {
        progress.report({ message: "正在创建云端自测…" });
        const created = await api.createDomainSelfTest(
          target.domainSlug,
          target.reference,
          {
            code,
            language: "python3",
            file_name: path.basename(document.fileName),
            version_id: target.versionId,
            ...(cases ? { cases } : {}),
          },
        );
        writeLog(
          host.output,
          "info",
          "SelfTest",
          `已发起云端自测 ${target.reference} · ${created.id}`,
        );
        return await pollSelfTest(
          () => api.domainSelfTest(target.domainSlug, created.id),
          {
            intervalMs: config.get<number>("pollIntervalSeconds", 2) * 1000,
            timeoutMs: config.get<number>("pollTimeoutSeconds", 180) * 1000,
            isCancelled: () => cancellation.isCancellationRequested,
            onUpdate: (current) => {
              progress.report({ message: `状态：${current.status}` });
            },
          },
        );
      },
    );

    const rawFeedback = await api
      .domainSelfTestFeedback(target.domainSlug, detail.id)
      .catch(() => null);
    const feedback = buildSelfTestFeedback(
      `${target.reference} · Self-Test`,
      detail,
      rawFeedback,
    );
    logFeedbackSummary(host.output, "SelfTest", feedback);
    openReportWebview(feedback, workspaceRoot);
  } catch (error) {
    await host.handleError("SelfTest", "云端自测失败", error);
  }
}
