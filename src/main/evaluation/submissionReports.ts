import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { EvaluationFeedback } from "../types";

export const DEFAULT_SUBMISSION_REPORT_RETENTION = 20;
const REPORT_FILENAME =
  /^submission-\d{13}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/;
let lastReportTimestamp = 0;

interface SubmissionReport {
  serverUrl: string;
  submissionId: string;
  domainSlug: string;
  reference: string;
  versionId: string;
  feedback: EvaluationFeedback;
}

export async function saveSubmissionReport(
  directory: string,
  report: SubmissionReport,
  retention: number,
): Promise<{ filePath: string; cleanupError?: unknown }> {
  const now = new Date();
  lastReportTimestamp = Math.max(now.getTime(), lastReportTimestamp + 1);
  const timestamp = String(lastReportTimestamp).padStart(13, "0");
  const filePath = path.join(
    directory,
    `submission-${timestamp}-${randomUUID()}.json`,
  );
  const temporary = `${filePath}.tmp`;
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(
      temporary,
      JSON.stringify({ savedAt: now.toISOString(), ...report }, null, 2) + "\n",
      { flag: "wx", mode: 0o600 },
    );
    await fs.rename(temporary, filePath);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }

  const limit =
    Number.isSafeInteger(retention) && retention >= 1
      ? retention
      : DEFAULT_SUBMISSION_REPORT_RETENTION;
  try {
    const files = await fs.readdir(directory, { withFileTypes: true });
    const oldReports = files
      .filter((file) => file.isFile() && REPORT_FILENAME.test(file.name))
      .map((file) => file.name)
      .sort()
      .reverse()
      .slice(limit);
    await Promise.all(
      oldReports.map((file) =>
        fs.rm(path.join(directory, file), { force: true }),
      ),
    );
    return { filePath };
  } catch (cleanupError) {
    return { filePath, cleanupError };
  }
}
