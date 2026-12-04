import * as path from "node:path";
import * as vscode from "vscode";
import { ApiError, type NeuroOjApi } from "../api/client";
import type { Domain, Problem, SelectedProblem, User } from "../types";
import { messageOf, showError, writeLog } from "../ui/messages";
import { syncWorkspaceProblemVersion } from "../workspace/config";
import { type createDraftStore, draftKey } from "./drafts";
import { createProblemSelectionState } from "./selectionState";
import type { ProblemsTreeProvider } from "./tree";

interface ProblemCommandOptions {
  tree: ProblemsTreeProvider;
  drafts: ReturnType<typeof createDraftStore>;
  output: vscode.LogOutputChannel;
  getApi(): NeuroOjApi;
  getServerUrl(): string;
  getUser(): User | undefined;
  getCandidateWorkspaceRoots(domainSlug?: string, reference?: string): string[];
  handleAuthenticatedError(error: unknown): Promise<void>;
  updateStatusBar(): void;
}

export function createProblemCommands(
  context: vscode.ExtensionContext,
  {
    tree,
    drafts,
    output,
    getApi,
    getServerUrl,
    getUser,
    getCandidateWorkspaceRoots,
    handleAuthenticatedError,
    updateStatusBar,
  }: ProblemCommandOptions,
) {
  const state = createProblemSelectionState(context.globalState);
  let refreshRevision = 0;

  function getDomain(): Domain | undefined {
    return state.getDomain(selectionScope());
  }

  function getSelectedProblem(): SelectedProblem | undefined {
    const scope = selectionScope();
    const domain = state.getDomain(scope);
    return domain ? state.getSelectedProblem(scope, domain.slug) : undefined;
  }

  async function updateSelectedProblem(
    selected: SelectedProblem,
  ): Promise<void> {
    const scope = selectionScope();
    const slug = selected.domainSlug ?? state.getDomain(scope)?.slug;
    if (!slug) return;
    await state.setSelectedProblem(scope, slug, selected);
    if (selectionScope() !== scope || getDomain()?.slug !== slug) return;
    tree.markSelected(selected);
    updateStatusBar();
  }

  async function refreshProblems(notify = true): Promise<Problem[]> {
    const scope = selectionScope();
    const api = getApi();
    const revision = ++refreshRevision;
    const isCurrent = () =>
      revision === refreshRevision &&
      getApi() === api &&
      selectionScope() === scope;
    tree.setLoading();
    try {
      const domains = await api.domains();
      if (!isCurrent()) return [];
      const activeSlug = state.getDomain(scope)?.slug;
      let domain = domains.find(
        (item) => item.slug === activeSlug && item.status !== "suspended",
      );
      if (!domain) {
        if (domains.length === 1) domain = domains[0];
        else domain = await pickDomain(domains);
        if (!isCurrent() || state.getDomain(scope)?.slug !== activeSlug)
          return [];
        if (!domain) {
          tree.setMessage("请选择工作空间");
          return [];
        }
        await state.setDomain(scope, domain);
      }
      if (!isCurrent() || state.getDomain(scope)?.slug !== domain.slug)
        return [];
      const problems = await api.domainProblems(domain.slug);
      if (!isCurrent() || state.getDomain(scope)?.slug !== domain.slug)
        return [];
      const selected = state.getSelectedProblem(scope, domain.slug);
      tree.setProblems(problems, selected);
      if (notify) {
        vscode.window.setStatusBarMessage(
          `Neuro OJ：已加载 ${problems.length} 道题目`,
          2500,
        );
      }
      return problems;
    } catch (error) {
      await handleAuthenticatedError(error);
      if (isCurrent()) tree.setMessage(`加载失败：${messageOf(error)}`);
      if (notify) showError(output, "Problems", "加载题目失败", error);
      else
        writeLog(
          output,
          "error",
          "Problems",
          `加载题目失败：${messageOf(error)}`,
        );
      return [];
    }
  }

  async function pickDomain(domains: Domain[]): Promise<Domain | undefined> {
    const item = await vscode.window.showQuickPick(
      domains
        .filter((domain) => domain.status !== "suspended")
        .map((domain) => ({
          label: domain.name,
          description: domain.slug,
          domain,
        })),
      { title: "选择 Neuro OJ 工作空间" },
    );
    return item?.domain;
  }

  async function selectDomain(): Promise<void> {
    const scope = selectionScope();
    const api = getApi();
    try {
      const domain = await pickDomain(await api.domains());
      if (!domain || getApi() !== api || selectionScope() !== scope) return;
      await state.setDomain(scope, domain);
      if (getApi() !== api || selectionScope() !== scope) return;
      updateStatusBar();
      await refreshProblems();
    } catch (error) {
      showError(output, "Problems", "切换工作空间失败", error);
    }
  }

  async function selectProblem(
    problem?: Problem,
  ): Promise<SelectedProblem | undefined> {
    const scope = selectionScope();
    const api = getApi();
    let domain = state.getDomain(scope);
    let chosen = problem;
    if (!chosen) {
      const problems = await refreshProblems(false);
      domain = state.getDomain(scope);
      const picked = await vscode.window.showQuickPick(
        problems.map((item) => ({
          label: `${item.display_id} · ${item.title}`,
          description: item.difficulty,
          problem: item,
        })),
        { title: "选择 Neuro OJ 题目", matchOnDescription: true },
      );
      chosen = picked?.problem;
    }
    const isCurrent = () =>
      getApi() === api &&
      selectionScope() === scope &&
      getDomain()?.slug === domain?.slug;
    if (!chosen || !domain || !isCurrent()) return undefined;
    const reference = chosen.display_id;
    if (!reference) {
      showError(
        output,
        "Problems",
        "无法选择题目",
        new Error("题目缺少公开题号，请刷新题库后重试"),
      );
      return undefined;
    }

    let versionId: string | null = null;
    let version: number | null = null;
    let submissionMode: "code" | "artifact" | "prediction" = "code";
    let judgeType: "dual" | "oi" = "dual";
    try {
      const detail = await api.domainProblem(domain.slug, reference);
      if (!isCurrent()) return undefined;
      const rawMode =
        detail.submission_mode ?? detail.content.submission_mode ?? "code";
      if (rawMode === "ui") {
        vscode.window.showWarningMessage(
          "界面题暂不支持在 IDE 提交，请在网站中作答",
        );
        return undefined;
      }
      if (
        rawMode === "code" &&
        detail.supported_languages &&
        !detail.supported_languages.includes("python3")
      ) {
        vscode.window.showWarningMessage(
          "此题不能通过 Python 代码提交，请在网站中作答",
        );
        return undefined;
      }
      submissionMode =
        rawMode === "artifact" || rawMode === "prediction" ? rawMode : "code";
      judgeType =
        detail.judge_type === "oi" || detail.content.judge_type === "oi"
          ? "oi"
          : "dual";
      versionId = detail.version_id;
      version = detail.version;
    } catch (err) {
      showError(
        output,
        "Problems",
        `读取题目版本失败（${domain.slug}/${reference}）`,
        err,
      );
      return undefined;
    }
    if (!versionId) {
      vscode.window.showWarningMessage(
        "该题目尚未发布任何版本，暂时无法提交（请联系管理员发布后重试）",
      );
      return undefined;
    }

    const selected: SelectedProblem = {
      domainSlug: domain.slug,
      reference,
      id: chosen.id,
      displayId: reference,
      title: chosen.title,
      versionId,
      version,
      submissionMode,
      judgeType,
    };
    await state.setSelectedProblem(scope, domain.slug, selected);
    if (!isCurrent()) return undefined;
    const rootsToSync = new Set<string>();
    const primaryRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (primaryRoot) rootsToSync.add(path.resolve(primaryRoot));
    for (const candidate of getCandidateWorkspaceRoots(
      domain.slug,
      reference,
    )) {
      rootsToSync.add(path.resolve(candidate));
    }
    for (const rootDir of rootsToSync) {
      await syncWorkspaceProblemVersion(
        rootDir,
        selected,
        getServerUrl(),
      ).catch((err) => {
        writeLog(
          output,
          "warn",
          "Workspace",
          `同步工作区题目版本失败：${messageOf(err)}`,
        );
      });
    }
    if (!isCurrent()) return undefined;
    tree.markSelected(selected);
    updateStatusBar();
    vscode.window.setStatusBarMessage(
      `当前题目：${selected.displayId} ${selected.title}` +
        (selected.version ? `（V${selected.version}）` : ""),
      3000,
    );
    return selected;
  }

  /** 模板草稿绑定服务器、账号、使用域、来源题号及不可变版本。 */
  async function openTemplate(): Promise<void> {
    const domain = getDomain();
    const selected = getSelectedProblem();
    if (!domain || !selected?.versionId || !selected.reference) {
      vscode.window.showWarningMessage("请先选择工作空间和已发布题目");
      return;
    }
    const server = getServerUrl();
    const actor = getUser()?.id ?? "";
    const key = draftKey(
      server,
      actor,
      domain.slug,
      selected.reference,
      selected.versionId,
    );
    try {
      let content = await drafts.read(server, actor, key);
      if (content === undefined) {
        const template = await getApi().domainTemplate(
          domain.slug,
          selected.reference,
          selected.versionId,
        );
        if (template.template_content === null) {
          vscode.window.showInformationMessage(
            "此作答版本没有 Python 代码模板",
          );
          return;
        }
        content = template.template_content;
      }
      if (
        getServerUrl() !== server ||
        getUser()?.id !== actor ||
        getDomain()?.slug !== domain.slug
      ) {
        return;
      }
      const document = await vscode.workspace.openTextDocument({
        content,
        language: "python",
      });
      const listener = vscode.workspace.onDidChangeTextDocument((event) => {
        if (
          getServerUrl() !== server ||
          getUser()?.id !== actor ||
          event.contentChanges.length === 0 ||
          event.document.uri.toString() !== document.uri.toString()
        )
          return;
        void drafts
          .save(server, actor, key, document.getText())
          .catch((error) =>
            showError(output, "Problems", "保存模板草稿失败", error),
          );
      });
      const close = vscode.workspace.onDidCloseTextDocument((closed) => {
        if (closed.uri.toString() === document.uri.toString()) {
          listener.dispose();
          close.dispose();
        }
      });
      context.subscriptions.push(listener, close);
      await vscode.window.showTextDocument(document);
      vscode.window.setStatusBarMessage(
        `模板草稿：${domain.slug} / ${selected.displayId} / V${selected.version}；保存文件后提交`,
        5000,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        vscode.window.showWarningMessage(
          "作答版本已变化。原文件和草稿保留，请重新选择题目确认新版本。",
        );
      } else {
        showError(output, "Problems", "读取版本模板失败", error);
      }
    }
  }

  /** 只显示版本沿革，作答版本仍由使用域题库策略决定。 */
  async function showVersions(): Promise<void> {
    const domain = getDomain();
    const selected = getSelectedProblem();
    if (!domain || !selected?.reference) {
      vscode.window.showWarningMessage("请先选择工作空间和题目");
      return;
    }
    try {
      let page = 1;
      for (;;) {
        const result = await getApi().domainVersions(
          domain.slug,
          selected.reference,
          page,
        );
        const choices = result.items.map((item) => ({
          label: `V${item.version}${item.version_id === result.answer_version_id ? " · 当前作答版本" : ""}`,
          description: item.change_note ?? "",
          detail: new Date(item.published_at).toLocaleString(),
          next: false,
        }));
        if (page * result.limit < result.total) {
          choices.push({
            label: "下一页",
            description: "",
            detail: "",
            next: true,
          });
        }
        const choice = await vscode.window.showQuickPick(choices, {
          title: `${domain.slug} / ${selected.displayId} · 版本沿革`,
          placeHolder: "作答版本由域题库策略决定；此列表不切换作答版本",
        });
        if (!choice?.next) return;
        page++;
      }
    } catch (error) {
      showError(output, "Problems", "读取版本沿革失败", error);
    }
  }

  function selectionScope(): string {
    return `${getServerUrl()}:${getUser()?.id ?? ""}`;
  }

  return {
    getDomain,
    getSelectedProblem,
    updateSelectedProblem,
    refreshProblems,
    selectDomain,
    selectProblem,
    openTemplate,
    showVersions,
  };
}
