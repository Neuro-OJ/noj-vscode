import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  createDraftStore,
  draftKey,
  draftKeysToClear,
} from "../../main/problems/drafts";

const draft = (...parts: string[]) => `neuroOj.draft:${JSON.stringify(parts)}`;

test("只清理当前服务器与当前账号的草稿键", () => {
  const mineA = draft("https://a.example", "u1", "school", "1001", "v1");
  const mineB = draft("https://a.example", "u1", "school", "1002", "v2");
  const otherUser = draft("https://a.example", "u2", "school", "1001", "v1");
  const otherServer = draft("https://b.example", "u1", "school", "1001", "v1");
  const keys = [
    mineA,
    otherUser,
    otherServer,
    mineB,
    "neuroOj.user",
    "neuroOj.domain:https://a.example:u1",
  ];

  assert.deepEqual(draftKeysToClear(keys, "https://a.example", "u1"), [
    mineA,
    mineB,
  ]);
});

test("格式不符合约定或不含账号的草稿键不清理", () => {
  const keys = [
    "neuroOj.draft:not-json",
    `neuroOj.draft:${JSON.stringify({ server: "https://a.example" })}`,
    `neuroOj.draft:${JSON.stringify(["https://a.example"])}`,
    `neuroOj.draft:${JSON.stringify(["https://a.example", 1, "school"])}`,
  ];

  assert.deepEqual(
    draftKeysToClear(keys, "https://a.example", "1"),
    [],
    "账号 id 必须是字符串，不能被数字类型混淆",
  );
});

test("未知账号（空串）不会误删其它账号的草稿", () => {
  const keys = [draft("https://a.example", "u1", "school", "1001", "v1")];

  assert.deepEqual(draftKeysToClear(keys, "https://a.example", ""), []);
});

test("草稿按域持久保存，退出只清理对应账号和服务器的草稿", async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "noj-draft-store-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const server = "https://a.example";
  const first = draftKey(server, "u1", "school-a", "1001", "v1");
  const second = draftKey(server, "u1", "school-b", "1001", "v1");
  const third = draftKey(server, "u2", "school-a", "1001", "v1");
  const values = new Map([
    [first, "old draft"],
    [third, "other user"],
  ]);
  const legacy = {
    get: <T>(key: string): T => values.get(key) as T,
    keys: () => [...values.keys()],
    async update(key: string) {
      values.delete(key);
    },
  };
  const store = createDraftStore(root, legacy);
  assert.equal(await store.read(server, "u1", first), "old draft");
  const saves = Promise.all([
    store.save(server, "u1", first, "first edit"),
    store.save(server, "u1", first, "last edit"),
    store.save(server, "u1", second, "other domain"),
  ]);
  assert.equal(await store.read(server, "u1", first), "last edit");
  await saves;
  const reopened = createDraftStore(root, legacy);
  assert.equal(await reopened.read(server, "u1", first), "last edit");
  assert.equal(await reopened.read(server, "u1", second), "other domain");
  await reopened.clear(server, "u1");
  assert.equal(await reopened.read(server, "u1", first), undefined);
  assert.equal(await reopened.read(server, "u1", second), undefined);
  assert.equal(await reopened.read(server, "u2", third), "other user");
});
