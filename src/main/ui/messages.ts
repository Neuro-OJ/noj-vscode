import * as vscode from "vscode";
import { ApiError } from "../api/client";

export function messageOf(error: unknown): string {
  if (error instanceof ApiError && error.requestId) {
    return `${error.message}（请求编号：${error.requestId}）`;
  }
  return error instanceof Error ? error.message : String(error);
}

export function showError(
  output: vscode.OutputChannel,
  prefix: string,
  error: unknown,
): void {
  const message = `${prefix}：${messageOf(error)}`;
  output.appendLine(`[错误] ${message}`);
  vscode.window.showErrorMessage(message, "查看输出").then((action) => {
    if (action === "查看输出") output.show(true);
  });
}
