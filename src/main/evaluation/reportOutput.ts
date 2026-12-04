import type * as vscode from "vscode";
import type { EvaluationFeedback } from "../types";
import { type LogArea, writeLog } from "../ui/messages";

export function logFeedbackSummary(
  output: vscode.LogOutputChannel,
  area: LogArea,
  feedback: EvaluationFeedback,
): void {
  const info = (message: string) => writeLog(output, "info", area, message);
  info(`状态：${feedback.status}`);
  if (feedback.score !== null) {
    info(`得分：${feedback.score.toFixed(2)} / ${feedback.maxScore}`);
  }
  if (feedback.timeMs != null) info(`耗时：${feedback.timeMs} ms`);
  if (feedback.memoryKb != null) {
    info(`内存：${feedback.memoryKb} KiB`);
  }
  if (feedback.metering) {
    info(
      `LLM Token：${feedback.metering.totalTokens}（调用 ${feedback.metering.callCount} 次）`,
    );
  }
  if (feedback.output) {
    info("评测输出：");
    info(feedback.output);
    if (feedback.outputTruncated) {
      writeLog(output, "warn", area, "输出已由服务端截断");
    }
  }
  output.show(true);
}
