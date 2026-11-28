import * as path from "node:path";
import * as vscode from "vscode";

const LAST_INITIALIZED_WORKSPACE_KEY = "neuroOj.lastInitializedWorkspace";

const INITIALIZED_WORKSPACES_KEY = "neuroOj.initializedWorkspaces";

export function createWorkspaceHistory(
  context: vscode.ExtensionContext,
  getScope: () => string,
) {
  async function rememberInitializedWorkspace(
    rootDir: string,
    domainSlug: string,
    reference: string,
  ): Promise<void> {
    const resolved = path.resolve(rootDir);
    await context.globalState.update(lastWorkspaceKey(), resolved);
    const map =
      context.globalState.get<Record<string, string>>(workspaceMapKey()) ?? {};
    await context.globalState.update(workspaceMapKey(), {
      ...map,
      [problemWorkspaceSlot(domainSlug, reference)]: resolved,
    });
  }

  function lastWorkspaceKey(): string {
    return `${LAST_INITIALIZED_WORKSPACE_KEY}:${getScope()}`;
  }

  function workspaceMapKey(): string {
    return `${INITIALIZED_WORKSPACES_KEY}:${getScope()}`;
  }

  function problemWorkspaceSlot(domainSlug: string, reference: string): string {
    return `${domainSlug}::${reference}`;
  }

  function getRememberedWorkspaceRoot(
    domainSlug: string,
    reference: string,
  ): string | undefined {
    const map = context.globalState.get<Record<string, string>>(
      workspaceMapKey(),
    );
    return map?.[problemWorkspaceSlot(domainSlug, reference)];
  }

  function getCandidateWorkspaceRoots(
    domainSlug?: string,
    reference?: string,
  ): string[] {
    const candidates: string[] = [];
    const seen = new Set<string>();
    const push = (dir?: string) => {
      if (!dir) return;
      const resolved = path.resolve(dir);
      if (seen.has(resolved)) return;
      seen.add(resolved);
      candidates.push(resolved);
    };
    if (domainSlug && reference) {
      push(getRememberedWorkspaceRoot(domainSlug, reference));
    }
    push(context.globalState.get<string>(lastWorkspaceKey()));
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      push(folder.uri.fsPath);
    }
    return candidates;
  }

  return {
    rememberInitializedWorkspace,
    getRememberedWorkspaceRoot,
    getCandidateWorkspaceRoots,
  };
}

export async function activateWorkspaceFolder(rootDir: string): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  const resolved = path.resolve(rootDir);
  if (
    folders &&
    folders.length > 0 &&
    !folders.some((folder) => path.resolve(folder.uri.fsPath) === resolved)
  ) {
    vscode.workspace.updateWorkspaceFolders(folders.length, 0, {
      uri: vscode.Uri.file(resolved),
    });
  }
}
