import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

/** 同一配置文件的窗口共享目录，每个地址单独保存，避免互相覆盖记录。 */
export function createServerHistory(directory: string) {
  return {
    async read(legacy: readonly string[] = []): Promise<string[]> {
      const files = await fs
        .readdir(directory, { withFileTypes: true })
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return [];
        });
      const entries: Array<{ address: string; usedAt: number }> = [];
      for (const file of files) {
        if (!file.isFile() || !/^[a-f\d]{64}\.json$/.test(file.name)) continue;
        try {
          const entry: unknown = JSON.parse(
            await fs.readFile(path.join(directory, file.name), "utf8"),
          );
          if (
            Array.isArray(entry) &&
            typeof entry[0] === "string" &&
            typeof entry[1] === "number" &&
            Number.isFinite(entry[1])
          ) {
            entries.push({ address: entry[0], usedAt: entry[1] });
          }
        } catch (error) {
          if (
            !(error instanceof SyntaxError) &&
            (error as NodeJS.ErrnoException).code !== "ENOENT"
          )
            throw error;
        }
      }
      entries.sort(
        (a, b) => b.usedAt - a.usedAt || a.address.localeCompare(b.address),
      );
      return [
        ...new Set([...entries.map((entry) => entry.address), ...legacy]),
      ];
    },
    async save(address: string): Promise<void> {
      const key = createHash("sha256").update(address).digest("hex");
      const file = path.join(directory, `${key}.json`);
      const temporary = `${file}.${randomUUID()}.tmp`;
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(temporary, JSON.stringify([address, Date.now()]), {
          flag: "wx",
          mode: 0o600,
        });
        await fs.rename(temporary, file);
      } catch (error) {
        await fs.rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
    },
  };
}
