import * as vscode from "vscode";
import { ApiError } from "../api/client";

export type LogArea =
  "Auth" | "Problems" | "Workspace" | "Submit" | "SelfTest" | "LocalMock";

export function writeLog(
  output: vscode.LogOutputChannel,
  level: "info" | "warn" | "error",
  area: LogArea,
  message: string,
): void {
  for (const line of message.split(/\r\n|[\r\n]/)) {
    output[level](`[${area}] ${line}`);
  }
}

export function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error instanceof ApiError) {
    const message = error.message.trim() || `请求失败（HTTP ${error.status}）`;
    return error.requestId
      ? `${message}（请求编号：${error.requestId}）`
      : message;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return (
    error.message.trim() ||
    (code ? `无法连接 Neuro OJ（${code}）` : "操作失败，请检查服务器地址和网络")
  );
}

export function showError(
  output: vscode.LogOutputChannel,
  area: LogArea,
  prefix: string,
  error: unknown,
): void {
  const message = `${prefix}：${messageOf(error)}`;
  writeLog(output, "error", area, message);
  vscode.window.showErrorMessage(message, "查看输出").then((action) => {
    if (action === "查看输出") output.show(true);
  });
}
