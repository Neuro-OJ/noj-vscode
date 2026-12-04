import * as vscode from "vscode";
import type { NeuroOjApi } from "../api/client";
import type { Domain, Problem, SelectedProblem } from "../types";
import type { LogArea } from "../ui/messages";
import {
  readWorkspaceProblemConfig,
  writeWorkspaceProblemConfig,
} from "./config";
import { type ResolvedTarget, resolveTargetWithWorkspace } from "./target";

export interface WorkflowHost {
  getApi(): NeuroOjApi;
  getServerUrl(): string;
  getWorkspaceRoot(): string | undefined;
  getCandidateWorkspaceRoots?(
    domainSlug?: string,
    reference?: string,
  ): string[];
  getRememberedWorkspaceRoot?(
    domainSlug: string,
    reference: string,
  ): string | undefined;
  rememberInitializedWorkspace?(
    rootDir: string,
    domainSlug: string,
    reference: string,
  ): Promise<void>;
  activateWorkspaceFolder?(rootDir: string): Promise<void>;
  getDomain(): Domain | undefined;
  getSelectedProblem(): SelectedProblem | undefined;
  updateSelectedProblem?(selected: SelectedProblem): Promise<void>;
  selectProblem(problem?: Problem): Promise<SelectedProblem | undefined>;
  ensureAuthenticated(): Promise<boolean>;
  handleError(area: LogArea, prefix: string, error: unknown): Promise<void>;
  readonly output: vscode.LogOutputChannel;
}

export async function resolveTargetProblem(
  host: WorkflowHost,
  problemArg?: Problem,
): Promise<ResolvedTarget | undefined> {
  const selected = host.getSelectedProblem();
  return await resolveTargetWithWorkspace({
    workspaceRoot: host.getWorkspaceRoot(),
    candidateWorkspaceRoots: host.getCandidateWorkspaceRoots?.(
      selected?.domainSlug,
      selected?.reference,
    ),
    getRememberedWorkspaceRoot: host.getRememberedWorkspaceRoot,
    selectedProblem: selected,
    problemArg,
    serverUrl: host.getServerUrl(),
    selectProblem: (problem) => host.selectProblem(problem),
    readWorkspaceConfig: readWorkspaceProblemConfig,
    writeWorkspaceConfig: writeWorkspaceProblemConfig,
    onConfigWarning: (message) => {
      vscode.window.showWarningMessage(message);
    },
  });
}
