import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { createServerHistory } from "../../main/auth/serverHistory";

test("多个窗口共享服务器历史，并行保存独立地址且重新打开时读取最新顺序", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(tmpdir(), "noj-server-history-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let time = 100;
  t.mock.method(Date, "now", () => time);
  const firstWindow = createServerHistory(directory);
  const secondWindow = createServerHistory(directory);
  const first = "https://first.example";
  const second = "https://second.example";
  const legacy = "https://previous.example";

  assert.deepEqual(await firstWindow.read([legacy]), [legacy]);
  await firstWindow.save(first);
  assert.deepEqual(await secondWindow.read([legacy]), [first, legacy]);

  time++;
  await Promise.all([firstWindow.save(first), secondWindow.save(second)]);
  assert.deepEqual(new Set(await firstWindow.read()), new Set([first, second]));

  time++;
  await secondWindow.save(second);
  assert.deepEqual(await firstWindow.read([legacy, first]), [
    second,
    first,
    legacy,
  ]);
});
