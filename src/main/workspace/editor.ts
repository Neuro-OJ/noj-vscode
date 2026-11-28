import * as vscode from "vscode";
import type { DirtyDocumentLike } from "./documents";

export function toDirtyDocumentLike(
  doc: vscode.TextDocument,
): DirtyDocumentLike {
  return {
    fileName: doc.fileName,
    fsPath: doc.uri.fsPath,
    scheme: doc.uri.scheme,
    isDirty: doc.isDirty,
    isUntitled: doc.isUntitled,
    save: async () => await doc.save(),
  };
}

export function toDirtyDocumentLikes(): DirtyDocumentLike[] {
  return vscode.workspace.textDocuments.map((doc) => toDirtyDocumentLike(doc));
}

export async function resolvePythonDocument(
  preferredEntry?: string,
  workspaceRoot?: string,
): Promise<vscode.TextDocument | undefined> {
  const active = vscode.window.activeTextEditor?.document;
  if (
    active &&
    (active.languageId === "python" ||
      active.fileName.toLowerCase().endsWith(".py"))
  ) {
    return active;
  }

  const targetName = preferredEntry || "submission.py";
  const pattern = workspaceRoot
    ? new vscode.RelativePattern(workspaceRoot, `**/${targetName}`)
    : `**/${targetName}`;
  const files = await vscode.workspace.findFiles(
    pattern,
    "**/{node_modules,.git,.venv,venv}/**",
    2,
  );
  if (files.length === 1) {
    const document = await vscode.workspace.openTextDocument(files[0]);
    await vscode.window.showTextDocument(document);
    return document;
  }
  if (files.length > 1) {
    const picked = await vscode.window.showQuickPick(
      files.map((uri) => ({
        label: vscode.workspace.asRelativePath(uri),
        uri,
      })),
      { title: `选择 ${targetName}` },
    );
    if (picked) return await vscode.workspace.openTextDocument(picked.uri);
    return undefined;
  }

  vscode.window.showWarningMessage(
    `请打开一个 Python 文件，或在工作区创建 ${targetName}`,
  );
  return undefined;
}
