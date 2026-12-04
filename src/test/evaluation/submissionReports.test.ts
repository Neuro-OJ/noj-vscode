import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { saveSubmissionReport } from "../../main/evaluation/submissionReports";
import type { EvaluationFeedback } from "../../main/types";

test("提交结果独立保存，按最新数量清理且保留目录中的其他文件", async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "noj-submit-reports-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const unrelated = path.join(root, "notes.json");
  await fs.writeFile(unrelated, "{}");
  const feedback: EvaluationFeedback = {
    source: "submission",
    title: "题目",
    status: "WA",
    score: 0,
    maxScore: 100,
    output: "first line\nlast line",
    dimensions: [],
    badcases: [],
    traces: [],
    locations: [],
  };
  const write = (submissionId: string, retention: number) =>
    saveSubmissionReport(
      root,
      {
        serverUrl: "https://neuro-oj.icu",
        submissionId,
        domainSlug: "main",
        reference: "1001",
        versionId: "v1",
        feedback,
      },
      retention,
    );

  const first = await write("first", 2);
  const [second, third] = await Promise.all([
    write("second", 2),
    write("third", 2),
  ]);
  assert.equal(first.cleanupError, undefined);
  assert.equal(second.cleanupError, undefined);
  assert.equal(third.cleanupError, undefined);
  assert.deepEqual(
    (await fs.readdir(root)).sort(),
    [unrelated, second.filePath, third.filePath]
      .map((file) => path.basename(file))
      .sort(),
  );
  const saved = JSON.parse(await fs.readFile(third.filePath, "utf8"));
  assert.equal(saved.submissionId, "third");
  assert.deepEqual(saved.feedback, feedback);

  const fourth = await write("fourth", 1);
  assert.equal(fourth.cleanupError, undefined);
  assert.deepEqual(
    (await fs.readdir(root)).sort(),
    [unrelated, fourth.filePath].map((file) => path.basename(file)).sort(),
  );
});
