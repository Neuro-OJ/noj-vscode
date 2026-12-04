import * as vscode from "vscode";
import { normalizeServerUrl } from "../api/http";
import { messageOf } from "../ui/messages";

interface ServerPick extends vscode.QuickPickItem {
  serverUrl?: string;
}

const presets = ["127.0.0.1:3000", "neuro-oj.icu"].map((label) => {
  const serverUrl = normalizeServerUrl(label);
  return { label, description: serverUrl, serverUrl };
});

export async function pickServerUrl(
  history: readonly string[],
): Promise<string | undefined> {
  const items: ServerPick[] = [
    { label: "$(add) 添加新服务器", alwaysShow: true },
  ];
  if (history.length > 0) {
    items.push({
      label: "最近使用的服务器",
      kind: vscode.QuickPickItemKind.Separator,
    });
    for (const serverUrl of history) {
      const preset = presets.find((item) => item.serverUrl === serverUrl);
      items.push(preset ?? { label: serverUrl, serverUrl });
    }
  }
  const unusedPresets = presets.filter(
    (item) => !history.includes(item.serverUrl),
  );
  if (unusedPresets.length > 0) {
    items.push(
      { label: "内置预设", kind: vscode.QuickPickItemKind.Separator },
      ...unusedPresets,
    );
  }

  const picked = await vscode.window.showQuickPick(items, {
    title: "配置 Neuro OJ 服务器",
    placeHolder: "搜索服务器…",
    matchOnDescription: true,
  });
  if (!picked) return undefined;
  if (picked.serverUrl) return picked.serverUrl;

  const value = await vscode.window.showInputBox({
    title: "添加新服务器",
    placeHolder: "例如 neuro-oj.icu 或 localhost:3000",
    ignoreFocusOut: true,
    validateInput(value) {
      try {
        const serverUrl = normalizeServerUrl(value);
        return {
          message: `将使用：${serverUrl}。按 Enter 确认后检查服务器连接。`,
          severity: vscode.InputBoxValidationSeverity.Info,
        };
      } catch (error) {
        return {
          message: messageOf(error),
          severity: vscode.InputBoxValidationSeverity.Error,
        };
      }
    },
  });
  return value === undefined ? undefined : normalizeServerUrl(value);
}
