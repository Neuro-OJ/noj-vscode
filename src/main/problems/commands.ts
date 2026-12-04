import * as path from "node:path";
import * as vscode from "vscode";
import { ApiError, type NeuroOjApi } from "../api/client";
import type { Domain, Problem, SelectedProblem, User } from "../types";
import { messageOf, showError, writeLog } from "../ui/messages";
import { syncWorkspaceProblemVersion } from "../workspace/config";
import { draftKey } from "./drafts";
import type { ProblemsTreeProvider } from "./tree";

const SELECTED_PROBLEM_KEY = "neuroOj.selectedProblem";

const DOMAIN_KEY = "neuroOj.domain";

interface ProblemCommandOptions {
  tree: ProblemsTreeProvider;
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
    output,
    getApi,
    getServerUrl,
    getUser,
    getCandidateWorkspaceRoots,
    handleAuthenticatedError,
    updateStatusBar,
  }: ProblemCommandOptions,
) {
  const pendingDraftSaves = new Set<Promise<void>>();

  function getDomain(): Domain | undefined {
    return context.globalState.get<Domain>(domainKey());
  }

  function getSelectedProblem(): SelectedProblem | undefined {
    const domain = getDomain();
    return domain
      ? context.globalState.get<SelectedProblem>(selectionKey(domain.slug))
      : undefined;
  }

  async function updateSelectedProblem(
    selected: SelectedProblem,
  ): Promise<void> {
    const slug = selected.domainSlug ?? getDomain()?.slug;
    if (!slug) return;
    await context.globalState.update(selectionKey(slug), selected);
    tree.markSelected(selected);
    updateStatusBar();
  }

  async function refreshProblems(notify = true): Promise<Problem[]> {
    tree.setLoading();
    try {
      let domain = context.globalState.get<Domain>(domainKey());
      const domains = await getApi().domains();
      domain = domains.find(
        (item) => item.slug === domain?.slug && item.status !== "suspended",
      );
      if (!domain) {
        if (domains.length === 1) domain = domains[0];
        else domain = await pickDomain(domains);
        if (!domain) {
          tree.setMessage("请选择工作空间");
          return [];
        }
        await context.globalState.update(domainKey(), domain);
      }
      const problems = await getApi().domainProblems(domain.slug);
      const selected = context.globalState.get<SelectedProblem>(
        selectionKey(domain.slug),
      );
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
      tree.setMessage(`加载失败：${messageOf(error)}`);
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
    try {
      const domain = await pickDomain(await getApi().domains());
      if (!domain) return;
      // Domain selection and drafts share the same Memento storage snapshot.
      await Promise.all(pendingDraftSaves);
      await context.globalState.update(domainKey(), domain);
      updateStatusBar();
      await refreshProblems();
    } catch (error) {
      showError(output, "Problems", "切换工作空间失败", error);
    }
  }

  async function selectProblem(
    problem?: Problem,
  ): Promise<SelectedProblem | undefined> {
    let chosen = problem;
    if (!chosen) {
      const problems = await refreshProblems(false);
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
    if (!chosen) return undefined;
    const domain = context.globalState.get<Domain>(domainKey());
    if (!domain) return undefined;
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
      const detail = await getApi().domainProblem(domain.slug, reference);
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
    await context.globalState.update(selectionKey(domain.slug), selected);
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
      await Promise.all(pendingDraftSaves);
      let content = context.globalState.get<string>(key);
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
        context.globalState.get<Domain>(domainKey())?.slug !== domain.slug
      ) {
        return;
      }
      const document = await vscode.workspace.openTextDocument({
        content,
        language: "python",
      });
      await context.globalState.update(key, content);
      const listener = vscode.workspace.onDidChangeTextDocument((event) => {
        if (
          event.contentChanges.length === 0 ||
          event.document.uri.toString() !== document.uri.toString()
        )
          return;
        const save = Promise.resolve(
          context.globalState.update(key, document.getText()),
        )
          .catch((error) =>
            showError(output, "Problems", "保存模板草稿失败", error),
          )
          .finally(() => {
            pendingDraftSaves.delete(save);
          });
        pendingDraftSaves.add(save);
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

  function domainKey(): string {
    return `${DOMAIN_KEY}:${getServerUrl()}:${getUser()?.id ?? ""}`;
  }

  function selectionKey(slug: string): string {
    return `${SELECTED_PROBLEM_KEY}:${getServerUrl()}:${getUser()?.id ?? ""}:${slug}`;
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
