import * as vscode from "vscode";
import { createSession } from "./auth/session";
import { runSelfTestCommand } from "./evaluation/selfTest";
import { runSubmitCommand } from "./evaluation/submit";
import { runLocalMockCommand } from "./localMock/command";
import { createProblemCommands } from "./problems/commands";
import { createDraftStore } from "./problems/drafts";
import { runPreviewStatement } from "./problems/preview";
import { ProblemItem, ProblemsTreeProvider } from "./problems/tree";
import type { Problem } from "./types";
import { showError, writeLog } from "./ui/messages";
import {
  activateWorkspaceFolder,
  createWorkspaceHistory,
} from "./workspace/history";
import { runInitWorkspace } from "./workspace/init";
import type { WorkflowHost } from "./workspace/targetCommand";

/** 激活 Neuro OJ 扩展。 */
export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  const output = vscode.window.createOutputChannel("Neuro OJ", { log: true });
  const tree = new ProblemsTreeProvider();
  const statusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    100,
  );
  // 暂停状态栏提交，避免误触。
  // statusBar.command = "neuroOj.submit";
  // statusBar.tooltip = "提交代码或产物 ZIP 到 Neuro OJ";
  statusBar.show();

  const drafts = createDraftStore(
    vscode.Uri.joinPath(context.globalStorageUri, "drafts").fsPath,
    context.globalState,
  );
  const session = createSession(context, {
    output,
    clearDrafts: drafts.clear,
    onAuthenticated: (notify) => problems.refreshProblems(notify),
    onSignedOut: (message) => tree.setMessage(message),
    onStatusChanged: updateStatusBar,
    onConfigurationError: (message) => {
      writeLog(output, "error", "Auth", message);
      tree.setMessage(message);
      statusBar.text = "$(warning) Neuro OJ 配置错误";
      statusBar.command = "neuroOj.configureServer";
    },
  });
  const history = createWorkspaceHistory(
    context,
    () => `${session.getServerUrl()}:${session.getUser()?.id ?? ""}`,
  );
  const problems = createProblemCommands(context, {
    tree,
    drafts,
    output,
    getApi: session.getApi,
    getServerUrl: session.getServerUrl,
    getUser: session.getUser,
    getCandidateWorkspaceRoots: history.getCandidateWorkspaceRoots,
    handleAuthenticatedError: session.handleAuthenticatedError,
    updateStatusBar,
  });
  const host: WorkflowHost = {
    getApi: session.getApi,
    getServerUrl: session.getServerUrl,
    getWorkspaceRoot: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    ...history,
    activateWorkspaceFolder,
    getDomain: problems.getDomain,
    getSelectedProblem: problems.getSelectedProblem,
    updateSelectedProblem: problems.updateSelectedProblem,
    selectProblem: problems.selectProblem,
    ensureAuthenticated: session.ensureAuthenticated,
    handleError: async (area, prefix, error) => {
      await session.handleAuthenticatedError(error);
      showError(output, area, prefix, error);
    },
    output,
  };

  context.subscriptions.push(
    output,
    statusBar,
    vscode.window.registerTreeDataProvider("neuroOj.problems", tree),
    vscode.commands.registerCommand("neuroOj.configureServer", () =>
      session.configureServer(),
    ),
    vscode.commands.registerCommand("neuroOj.login", () => session.login()),
    vscode.commands.registerCommand("neuroOj.useToken", () =>
      session.useToken(),
    ),
    vscode.commands.registerCommand("neuroOj.logout", () => session.logout()),
    vscode.commands.registerCommand("neuroOj.refreshProblems", () =>
      problems.refreshProblems(),
    ),
    vscode.commands.registerCommand(
      "neuroOj.selectProblem",
      (argument?: Problem | ProblemItem) =>
        problems.selectProblem(problemFromCommandArgument(argument)),
    ),
    vscode.commands.registerCommand("neuroOj.selectDomain", () =>
      problems.selectDomain(),
    ),
    vscode.commands.registerCommand("neuroOj.openTemplate", () =>
      problems.openTemplate(),
    ),
    vscode.commands.registerCommand("neuroOj.showVersions", () =>
      problems.showVersions(),
    ),
    vscode.commands.registerCommand(
      "neuroOj.initWorkspace",
      (argument?: Problem | ProblemItem) =>
        runInitWorkspace(host, problemFromCommandArgument(argument)),
    ),
    vscode.commands.registerCommand(
      "neuroOj.previewStatement",
      (argument?: Problem | ProblemItem) =>
        runPreviewStatement(host, problemFromCommandArgument(argument)),
    ),
    vscode.commands.registerCommand("neuroOj.runLocalMock", () =>
      runLocalMockCommand(host),
    ),
    vscode.commands.registerCommand("neuroOj.selfTest", () =>
      runSelfTestCommand(host),
    ),
    vscode.commands.registerCommand("neuroOj.submit", () =>
      runSubmitCommand(
        host,
        vscode.Uri.joinPath(context.globalStorageUri, "submission-reports")
          .fsPath,
      ),
    ),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("neuroOj.serverUrl") ||
        event.affectsConfiguration("neuroOj.requestTimeoutSeconds")
      )
        void session.initializeApi();
    }),
  );

  await session.initializeApi();

  function updateStatusBar(): void {
    const domain = problems.getDomain();
    const selected = problems.getSelectedProblem();
    const user = session.getUser();
    statusBar.text = selected
      ? `$(book) ${domain?.slug} · ${selected.displayId}`
      : user
        ? "$(book) Neuro OJ"
        : "$(account) 登录 Neuro OJ";
    // statusBar.command = user ? "neuroOj.submit" : "neuroOj.login";
    statusBar.command = user ? undefined : "neuroOj.login";
  }
}

function problemFromCommandArgument(
  argument: Problem | ProblemItem | undefined,
): Problem | undefined {
  return argument instanceof ProblemItem ? argument.problemData : argument;
}
