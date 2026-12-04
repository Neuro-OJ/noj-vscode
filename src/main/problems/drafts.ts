import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Memento } from "vscode";

const DRAFT_PREFIX = "neuroOj.draft:";

/** 模板草稿键：前缀 + JSON 数组（服务器、账号、域、题号、版本、语言）。 */
export function draftKey(
  server: string,
  actor: string,
  slug: string,
  reference: string,
  versionId: string,
): string {
  return `${DRAFT_PREFIX}${JSON.stringify([server, actor, slug, reference, versionId, "python3"])}`;
}

/** 筛出属于指定服务器与账号的草稿键，供退出登录时清理；格式不符的键一律不碰。 */
export function draftKeysToClear(
  keys: readonly string[],
  server: string,
  actor: string,
): string[] {
  return keys.filter((key) => {
    if (!key.startsWith(DRAFT_PREFIX)) return false;
    let parts: unknown;
    try {
      parts = JSON.parse(key.slice(DRAFT_PREFIX.length));
    } catch {
      return false;
    }
    return (
      Array.isArray(parts) &&
      typeof parts[0] === "string" &&
      typeof parts[1] === "string" &&
      parts[0] === server &&
      parts[1] === actor
    );
  });
}

export function createDraftStore(
  directory: string,
  legacy: Pick<Memento, "get" | "keys" | "update">,
) {
  let writes = Promise.resolve();

  function queue(write: () => Promise<void>): Promise<void> {
    const result = writes.then(write);
    writes = result.catch(() => {});
    return result;
  }

  function scopePath(server: string, actor: string): string {
    return path.join(directory, hash(JSON.stringify([server, actor])));
  }

  function draftPath(server: string, actor: string, key: string): string {
    return path.join(scopePath(server, actor), hash(key) + ".py");
  }

  return {
    async read(
      server: string,
      actor: string,
      key: string,
    ): Promise<string | undefined> {
      await writes;
      try {
        return await fs.readFile(draftPath(server, actor, key), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return legacy.get<string>(key);
      }
    },
    save(
      server: string,
      actor: string,
      key: string,
      content: string,
    ): Promise<void> {
      return queue(async () => {
        const file = draftPath(server, actor, key);
        const temporary = file + "." + randomUUID() + ".tmp";
        await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        try {
          await fs.writeFile(temporary, content, { flag: "wx", mode: 0o600 });
          await fs.rename(temporary, file);
        } catch (error) {
          await fs.rm(temporary, { force: true }).catch(() => {});
          throw error;
        }
      });
    },
    clear(server: string, actor: string): Promise<void> {
      return queue(async () => {
        for (const key of draftKeysToClear(legacy.keys(), server, actor)) {
          await legacy.update(key, undefined);
        }
        await fs.rm(scopePath(server, actor), { recursive: true, force: true });
      });
    },
  };
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
