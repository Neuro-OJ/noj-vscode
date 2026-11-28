import * as path from "node:path";
import {
  type DirtyDocumentLike,
  saveDirtyDocumentsInWorkspace,
} from "../workspace/documents";

export type PrepareTrackBResult =
  | { ok: true; savedCount: number }
  | {
      ok: false;
      reason: "untitled" | "save_failed";
      fileName: string;
      detail?: string;
    };

/**
 * 轨道 B 启动前检查入口 Python 文档及工作区脏文件：
 * - 若入口文档尚未命名保存（`untitled`），中止并提示先保存到磁盘；
 * - 若入口文档或工作区内文件存在未保存修改，则先落盘保存，避免评测磁盘旧内容。
 */
export async function preparePythonMockDocuments(
  entryDocument: DirtyDocumentLike,
  workspaceRoot: string | undefined,
  documents: readonly DirtyDocumentLike[],
): Promise<PrepareTrackBResult> {
  if (entryDocument.isUntitled || entryDocument.scheme === "untitled") {
    return {
      ok: false,
      reason: "untitled",
      fileName: entryDocument.fileName,
    };
  }

  let savedCount = 0;
  if (entryDocument.isDirty && entryDocument.scheme === "file") {
    try {
      const saved = await entryDocument.save();
      if (!saved) {
        return {
          ok: false,
          reason: "save_failed",
          fileName: entryDocument.fileName,
        };
      }
      savedCount++;
    } catch (error) {
      return {
        ok: false,
        reason: "save_failed",
        fileName: entryDocument.fileName,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  if (workspaceRoot) {
    const entryResolved =
      entryDocument.scheme === "file"
        ? path.resolve(entryDocument.fsPath)
        : undefined;
    const remainingDocs = entryResolved
      ? documents.filter(
          (doc) =>
            !(
              doc.scheme === "file" &&
              path.resolve(doc.fsPath) === entryResolved
            ),
        )
      : documents;
    const wsSave = await saveDirtyDocumentsInWorkspace(
      workspaceRoot,
      remainingDocs,
    );
    if (!wsSave.ok) {
      return {
        ok: false,
        reason: "save_failed",
        fileName: wsSave.failedFile,
        detail: wsSave.reason,
      };
    }
    savedCount += wsSave.savedCount;
  }

  return { ok: true, savedCount };
}
