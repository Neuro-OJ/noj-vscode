import assert from "node:assert/strict";
import test from "node:test";
import { buildSubmissionFeedback } from "../../main/evaluation/feedbackAdapter";
import { buildSubmissionReportView } from "../../main/evaluation/reportData";
import { renderReportHtml } from "../../main/evaluation/reportHtml";
import type { EvaluationResult, SubmissionDetail } from "../../main/types";

function submission(result: Partial<EvaluationResult> = {}): SubmissionDetail {
  return {
    id: "test-submission",
    status: "finished",
    problem_id: "test-problem",
    file_name: "solution.py",
    queue_position: null,
    queue_length: null,
    result_visibility: "cases",
    result: {
      status: "finished",
      score: null,
      output: null,
      output_truncated: null,
      time_ms: null,
      memory_kb: null,
      details: null,
      ...result,
    },
  };
}

function render(
  detail: SubmissionDetail,
  rawFeedback: Record<string, unknown> | null = null,
): string {
  const savedFeedback = buildSubmissionFeedback(
    "报告验收",
    detail,
    rawFeedback,
  );
  const originalJson = JSON.stringify(savedFeedback);
  const view = buildSubmissionReportView(savedFeedback, detail, rawFeedback);
  assert.equal(JSON.stringify(savedFeedback), originalJson);
  assert.ok(!("submission" in savedFeedback));
  return renderReportHtml(view);
}

test("部分通过时显示子任务与所有测试点，并在行内展开公开输出", () => {
  const detail = submission({
    verdict: "WA",
    score: 5000,
    time_ms: 0,
    output: "AGGREGATE_JUDGE_OUTPUT",
    details: {
      oi: {
        max_score: 8000,
        subtasks: [
          {
            id: "样例组",
            score: 5000,
            max_score: 10000,
            cases: [
              { case_id: "case-pass", verdict: "AC", visibility: "visible" },
              {
                case_id: "case-fail",
                verdict: "WA",
                visibility: "visible",
                time_ms: 22,
                memory_kb: 512,
                expected_output: "2",
              },
              {
                case_id: "case-hidden",
                verdict: "WA",
                visibility: "hidden",
                actual_output: "PRIVATE_OUTPUT",
              },
            ],
          },
        ],
      },
    },
  });
  const html = render(detail, {
    cases: [{ case_id: "case-pass", status: "AC", score: 50, max_score: 50 }],
    badcases: [
      {
        case_id: "case-fail",
        status: "WA",
        score: 0,
        max_score: 50,
        actual_output: "<long>".repeat(500),
        reasoning: "答案不匹配",
      },
      {
        case_id: "case-hidden",
        status: "WA",
        actual_output: "PRIVATE_FEEDBACK",
      },
    ],
  });
  assert.match(html, /测试点通过<\/div><div[^>]*>1 \/ 3/);
  assert.match(html, />50\.00 \/ 80</);
  assert.match(html, /耗时<\/div><div[^>]*>0 ms/);
  assert.ok(html.indexOf("子任务 样例组") < html.indexOf("case-pass"));
  assert.match(html, /子任务 样例组[\s\S]*?50 \/ 100/);
  assert.match(html, />case-pass<[\s\S]*?>AC<[\s\S]*?>50 \/ 50<\/span>/);
  assert.match(
    html,
    /<details class="test-case"><summary[^>]*><span[^>]*>case-fail</,
  );
  assert.match(html, /case-fail[\s\S]*?>0 \/ 50<\/span>/);
  assert.match(html, /期望输出<\/div><pre>2<\/pre>/);
  assert.match(html, /实际输出<\/div><pre>&lt;long&gt;/);
  assert.match(html, /耗时 22 ms · 内存 512 KiB/);
  assert.match(html, /case-hidden/);
  assert.match(html, /case-hidden[\s\S]*?>未提供<\/span>/);
  assert.doesNotMatch(html, /均分|服务器未返回逐点得分/);
  assert.doesNotMatch(
    html,
    /评测输出|AGGREGATE_JUDGE_OUTPUT|PRIVATE_OUTPUT|PRIVATE_FEEDBACK|<long>/,
  );
});

test("所有测试点缺少得分时显示按总得分计算的均分", () => {
  const html = render(
    submission({
      score: 1000,
      details: {
        score_content: 8,
        score_format: 2,
        cases: Array.from({ length: 20 }, (_, index) => ({
          case_id: `v${String(index + 1).padStart(3, "0")}`,
          status: "Accepted",
          time_ms: 1,
        })),
      },
    }),
  );
  assert.match(html, />10\.00 分</);
  assert.match(html, />20 \/ 20</);
  assert.match(html, /class="case-score">均分<\/span>/);
  assert.match(html, /均分按总得分除以已显示的测试点数计算/);
  assert.equal(
    (html.match(/class="num case-score">0\.50<\/span>/g) ?? []).length,
    20,
  );
  assert.match(html, /v001/);
  assert.doesNotMatch(html, /10\.00 \/|>未提供<\/span>/);
});

test("编译失败时优先显示诊断，不展示测试点表或重复的评测输出", () => {
  const html = render(
    submission({
      verdict: "CE",
      output: "OTHER_OUTPUT",
      details: {
        oi: { compile_error: "SyntaxError: <invalid>" },
        cases: [{ case_id: "skipped-case", status: "IGN" }],
      },
    }),
  );
  assert.match(html, /CE · 编译失败/);
  assert.match(html, /编译诊断<\/h2><pre>SyntaxError: &lt;invalid&gt;/);
  assert.doesNotMatch(html, /测试点明细|评测输出|OTHER_OUTPUT|skipped-case/);
});

test("仅返回失败样例时仍可展开，缺失的总分和通过数不补零", () => {
  const html = render(submission(), {
    badcases: [{ case_id: "legacy", status: "WA", message: "旧版反馈" }],
  });
  assert.match(html, /测试点明细/);
  assert.match(html, /旧版反馈/);
  assert.doesNotMatch(html, /class="metric-card"|测试点通过/);
  const onlyFailures = render(submission({ score: 1000 }), {
    badcases: [{ case_id: "legacy", status: "WA" }],
  });
  assert.match(onlyFailures, />10\.00 分</);
  assert.doesNotMatch(onlyFailures, /均分/);
  assert.doesNotMatch(render(submission()), /测试点明细|class="metric-card"/);
});

test("保留部分测试点列表未包含的失败项并计入通过数", () => {
  const html = render(submission({ score: 1000 }), {
    cases: [{ case_id: "pass", status: "AC" }],
    badcases: [{ case_id: "fail", status: "WA", reasoning: "缺失的失败详情" }],
  });
  assert.match(html, /测试点通过<\/div><div[^>]*>1 \/ 2/);
  assert.match(html, />pass<\/span>/);
  assert.match(html, />fail<\/span>[\s\S]*?缺失的失败详情/);
});

test("无稳定 ID 的失败详情单独展示，生成的编号不会用于归并", () => {
  const html = render(
    submission({
      score: 1000,
      details: { cases: [{ status: "AC" }, { status: "WA" }] },
    }),
    { badcases: [{ status: "WA", actual_output: "单独展示的失败输出" }] },
  );
  const parts = html.split("<h3>未关联的失败记录</h3>");
  assert.equal(parts.length, 2);
  assert.match(
    parts[0],
    />#1<\/span>[\s\S]*?>AC<\/span>[\s\S]*?>#2<\/span>[\s\S]*?>WA<\/span>/,
  );
  assert.doesNotMatch(parts[0], /单独展示的失败输出|测试点通过|>均分</);
  assert.match(parts[1], /单独展示的失败输出/);
});

test("ACM 比赛的 CE 摘要只显示后端公开并经过转义的编译诊断", () => {
  const cases = [{ case_id: "PRIVATE_CASE", status: "IGN" }];
  const detail = {
    ...submission({
      verdict: "CE",
      output: "PRIVATE_OUTPUT",
      details: {
        compile_error: "PRIVATE_DETAIL_DIAGNOSTIC",
        oi: { compile_error: "语法错误：<token> & value", cases },
        cases,
      },
    }),
    result_visibility: "summary" as const,
  };
  const rawFeedback = {
    output: "PRIVATE_FEEDBACK_OUTPUT",
    compile_error: "PRIVATE_FEEDBACK_DIAGNOSTIC",
  };
  const html = render(detail, rawFeedback);
  assert.match(html, /CE · 编译失败/);
  assert.match(
    html,
    /编译诊断<\/h2><pre>语法错误：&lt;token&gt; &amp; value<\/pre>/,
  );
  assert.doesNotMatch(html, /<token>|PRIVATE_|测试点明细|评测输出/);

  assert(detail.result);
  const withoutDiagnostic = render(
    {
      ...detail,
      result: {
        ...detail.result,
        details: { compile_error: "PRIVATE_DETAIL_DIAGNOSTIC" },
      },
    },
    rawFeedback,
  );
  assert.match(withoutDiagnostic, /CE · 编译失败/);
  assert.doesNotMatch(withoutDiagnostic, /编译诊断|PRIVATE_/);

  const hidden = render(
    { ...detail, result_visibility: "hidden" },
    rawFeedback,
  );
  assert.match(hidden, /结果暂未公开/);
  assert.doesNotMatch(hidden, /编译诊断|语法错误|PRIVATE_|CE · 编译失败/);
});

test("比赛摘要及未公开的报告都不渲染随响应返回的测试点或输出", () => {
  const detail = submission({
    verdict: "WA",
    score: 3000,
    output: "HIDDEN_OUTPUT",
    details: {
      oi: { compile_error: "HIDDEN_DIAGNOSTIC" },
      cases: [{ case_id: "HIDDEN_CASE", status: "WA" }],
    },
  });
  const rawFeedback = {
    output: "HIDDEN_OUTPUT",
    summary: "HIDDEN_SUMMARY",
    dimensions: [{ name: "HIDDEN_DIMENSION", score: 12 }],
    traces: [{ model: "HIDDEN_TRACE" }],
  };
  const summary = render(
    { ...detail, result_visibility: "summary" },
    rawFeedback,
  );
  assert.match(summary, /30\.00 分/);
  assert.doesNotMatch(summary, /30\.00 \/ 100/);
  assert.doesNotMatch(summary, /HIDDEN_|测试点明细|编译诊断|Token 用量/);

  for (const hidden of [
    render({ ...detail, result_visibility: "hidden" }, rawFeedback),
    render({ ...detail, resource_available: false }, rawFeedback),
    render(detail, { ...rawFeedback, visibility: "hidden" }),
  ]) {
    assert.match(hidden, /结果暂未公开/);
    assert.doesNotMatch(
      hidden,
      /HIDDEN_|测试点明细|编译诊断|class="metric-card"|>WA</,
    );
  }
});
