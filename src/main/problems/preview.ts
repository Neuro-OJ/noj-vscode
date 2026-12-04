import type { Problem } from "../types";
import {
  type WorkflowHost,
  resolveTargetProblem,
} from "../workspace/targetCommand";
import { openStatementWebview } from "./statementWebview";

/** 预览当前或指定题目的 Markdown 题面、样例与版本信息。 */
export async function runPreviewStatement(
  host: WorkflowHost,
  problemArg?: Problem,
): Promise<void> {
  if (!(await host.ensureAuthenticated())) return;
  const target = await resolveTargetProblem(host, problemArg);
  if (!target) return;

  try {
    const detail = await host
      .getApi()
      .domainProblem(target.domainSlug, target.reference);
    openStatementWebview(detail, {
      domainSlug: target.domainSlug,
      reference: target.reference,
    });
  } catch (error) {
    await host.handleError("Problems", "加载题面失败", error);
  }
}
