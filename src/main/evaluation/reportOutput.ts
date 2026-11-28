import type * as vscode from "vscode";
import type { EvaluationFeedback } from "../types";

export function logFeedbackSummary(
  output: vscode.OutputChannel,
  feedback: EvaluationFeedback,
): void {
  output.appendLine(`状态：${feedback.status}`);
  if (feedback.score !== null) {
    output.appendLine(
      `得分：${feedback.score.toFixed(2)} / ${feedback.maxScore}`,
    );
  }
  if (feedback.timeMs != null) output.appendLine(`耗时：${feedback.timeMs} ms`);
  if (feedback.memoryKb != null) {
    output.appendLine(`内存：${feedback.memoryKb} KiB`);
  }
  if (feedback.metering) {
    output.appendLine(
      `LLM Token：${feedback.metering.totalTokens}（调用 ${feedback.metering.callCount} 次）`,
    );
  }
  if (feedback.output) {
    output.appendLine("\n评测输出：");
    output.appendLine(feedback.output);
    if (feedback.outputTruncated) {
      output.appendLine("[输出已由服务端截断]");
    }
  }
  output.show(true);
}
