import type { SelfTestCaseInput } from "../types";

/** 仅 OI 题型支持提交自定义自测用例；双容器（dual）或未知题型一律走默认自测。 */
export function supportsCustomSelfTestCases(judgeType?: string): boolean {
  return judgeType === "oi";
}

/** 仅单文件代码提交模式（code）支持云端代码自测（Self-Test）。 */
export function supportsCloudSelfTest(submissionMode?: string): boolean {
  return !submissionMode || submissionMode === "code";
}

/** 若当前提交模式不支持云端代码自测，返回面向用户的说明文案；支持时返回 `undefined`。 */
export function getUnsupportedCloudSelfTestMessage(
  submissionMode?: string,
): string | undefined {
  if (supportsCloudSelfTest(submissionMode)) return undefined;
  if (submissionMode === "artifact") {
    return "当前题目为多文件产物提交模式（artifact），不支持云端代码自测（Self-Test），请使用本地 Mock 调试或直接提交 ZIP 产物";
  }
  if (submissionMode === "prediction") {
    return "当前题目为预测结果提交模式（prediction），不支持云端代码自测（Self-Test），请使用本地调试或直接提交预测文件";
  }
  return `当前题目提交模式（${submissionMode}）不支持云端代码自测（Self-Test），仅支持 code 模式题目`;
}

/** 构造带唯一合法 id（匹配服务端 `[A-Za-z0-9_-]{1,100}`）的自定义自测用例列表。 */
export function buildCustomSelfTestCases(
  inputs: readonly string[],
  prefix = "custom",
): SelfTestCaseInput[] {
  const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "") || "custom";
  return inputs.map((input, idx) => ({
    id: `${safePrefix}-${idx + 1}`,
    input,
  }));
}
