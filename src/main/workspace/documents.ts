import * as path from "node:path";

export interface DirtyDocumentLike {
  fileName: string;
  fsPath: string;
  scheme: string;
  isDirty: boolean;
  isUntitled?: boolean;
  save(): Promise<boolean>;
}

/** 判断文件是否位于指定工作区根目录内。 */
export function isPathWithinRoot(filePath: string, rootDir: string): boolean {
  const rel = path.relative(path.resolve(rootDir), path.resolve(filePath));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** 打包 ZIP 前保存工作区内所有未保存文档；任一取消或失败即中止提交。 */
export async function saveDirtyDocumentsInWorkspace(
  workspaceRoot: string,
  documents: readonly DirtyDocumentLike[],
): Promise<
  | { ok: true; savedCount: number }
  | { ok: false; failedFile: string; reason?: string }
> {
  let savedCount = 0;
  for (const doc of documents) {
    if (
      !doc.isDirty ||
      doc.scheme !== "file" ||
      !isPathWithinRoot(doc.fsPath, workspaceRoot)
    ) {
      continue;
    }
    try {
      const saved = await doc.save();
      if (!saved) {
        return { ok: false, failedFile: doc.fileName };
      }
      savedCount++;
    } catch (error) {
      return {
        ok: false,
        failedFile: doc.fileName,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return { ok: true, savedCount };
}

/** 若目标单文件在编辑器中打开且存在未保存修改，则在读取上传前先保存。 */
export async function saveDocumentIfDirty(
  filePath: string,
  documents: readonly DirtyDocumentLike[],
): Promise<
  | { ok: true; saved: boolean }
  | { ok: false; failedFile: string; reason?: string }
> {
  const target = path.resolve(filePath);
  const matched = documents.find(
    (doc) => doc.scheme === "file" && path.resolve(doc.fsPath) === target,
  );
  if (!matched || !matched.isDirty) {
    return { ok: true, saved: false };
  }
  try {
    const saved = await matched.save();
    if (!saved) {
      return { ok: false, failedFile: matched.fileName };
    }
    return { ok: true, saved: true };
  } catch (error) {
    return {
      ok: false,
      failedFile: matched.fileName,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}
