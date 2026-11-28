import * as vscode from "vscode";
import { ApiError, NeuroOjApi } from "../api/client";
import { normalizeServerUrl } from "../api/http";
import { draftKeysToClear } from "../problems/drafts";
import type { User } from "../types";
import { messageOf, showError } from "../ui/messages";

const USER_KEY = "neuroOj.user";

interface SessionOptions {
  output: vscode.OutputChannel;
  onAuthenticated(notify?: boolean): Promise<unknown>;
  onSignedOut(message: string): void;
  onStatusChanged(): void;
  onConfigurationError(message: string): void;
}

export function createSession(
  context: vscode.ExtensionContext,
  {
    output,
    onAuthenticated,
    onSignedOut,
    onStatusChanged,
    onConfigurationError,
  }: SessionOptions,
) {
  let api: NeuroOjApi;
  let currentServerUrl = "";

  async function initializeApi(): Promise<void> {
    try {
      const config = vscode.workspace.getConfiguration("neuroOj");
      const serverUrl = normalizeServerUrl(
        config.get<string>("serverUrl", "http://localhost:3000"),
      );
      currentServerUrl = serverUrl;
      const timeoutMs = config.get<number>("requestTimeoutSeconds", 15) * 1000;
      api = new NeuroOjApi(serverUrl, timeoutMs);
      const token = await context.secrets.get(tokenKey(serverUrl));
      api.setToken(token);
      const authenticated = Boolean(token);
      await setAuthenticated(authenticated);
      onStatusChanged();
      if (authenticated) {
        await onAuthenticated(false);
      } else {
        onSignedOut("请先登录 Neuro OJ");
      }
    } catch (error) {
      onConfigurationError(`服务器配置错误：${messageOf(error)}`);
    }
  }

  async function configureServer(): Promise<void> {
    const config = vscode.workspace.getConfiguration("neuroOj");
    const current = config.get<string>("serverUrl", "http://localhost:3000");
    const input = await vscode.window.showInputBox({
      title: "配置 Neuro OJ 服务器",
      prompt: "请输入网站地址，例如 https://noj.example.com",
      value: current,
      ignoreFocusOut: true,
    });
    if (input === undefined) return;

    try {
      const serverUrl = normalizeServerUrl(input);
      const timeoutMs = config.get<number>("requestTimeoutSeconds", 15) * 1000;
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "正在连接 Neuro OJ…",
          },
          async () => {
            const probe = new NeuroOjApi(serverUrl, timeoutMs);
            await probe.checkConnection();
          },
        );
      } catch (error) {
        const action = await vscode.window.showWarningMessage(
          `暂时无法连接 ${serverUrl}：${messageOf(error)}`,
          "仍然保存",
          "取消",
        );
        if (action !== "仍然保存") return;
      }
      await config.update(
        "serverUrl",
        serverUrl,
        vscode.ConfigurationTarget.Global,
      );
      await initializeApi();
      vscode.window.showInformationMessage(
        `Neuro OJ 服务器已设置为 ${serverUrl}`,
      );
    } catch (error) {
      showError(output, "服务器地址不可用", error);
    }
  }

  async function ensureAuthenticated(): Promise<boolean> {
    const token = await context.secrets.get(tokenKey(currentServerUrl));
    if (token) return true;
    const action = await vscode.window.showWarningMessage(
      "请先登录 Neuro OJ",
      "登录",
      "使用令牌",
    );
    if (action === "登录") await login();
    if (action === "使用令牌") await useToken();
    return Boolean(await context.secrets.get(tokenKey(currentServerUrl)));
  }

  async function login(): Promise<void> {
    const loginName = await vscode.window.showInputBox({
      title: "登录 Neuro OJ",
      prompt: "用户名或邮箱",
      ignoreFocusOut: true,
    });
    if (!loginName) return;
    const password = await vscode.window.showInputBox({
      title: "登录 Neuro OJ",
      prompt: "密码",
      password: true,
      ignoreFocusOut: true,
    });
    if (!password) return;

    try {
      let result: { user: User; token: string };
      try {
        result = await api.login(loginName, password);
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== "TFA_REQUIRED") {
          throw error;
        }
        const code = await vscode.window.showInputBox({
          title: "两步验证",
          prompt: "请输入 6 位验证码或恢复码",
          password: true,
          ignoreFocusOut: true,
        });
        if (!code) return;
        result = await api.login(loginName, password, code);
      }
      if (result.user.must_change_password) {
        throw new Error("账号需要先在 Neuro OJ 网站修改初始密码");
      }
      await saveSession(result.token, result.user);
      vscode.window.showInformationMessage(
        `已登录 Neuro OJ：${result.user.username}`,
      );
      await onAuthenticated();
    } catch (error) {
      showError(output, "登录失败", error);
    }
  }

  async function useToken(): Promise<void> {
    const token = await vscode.window.showInputBox({
      title: "使用 Neuro OJ 访问令牌",
      prompt: "令牌只会保存在系统加密凭据存储中",
      password: true,
      ignoreFocusOut: true,
    });
    if (!token) return;

    try {
      api.setToken(token);
      const user = await api.currentUser();
      if (user.must_change_password) {
        throw new Error("账号需要先在 Neuro OJ 网站修改初始密码");
      }
      await saveSession(token, user);
      vscode.window.showInformationMessage(
        `访问令牌有效，已登录：${user.username}`,
      );
      await onAuthenticated();
    } catch (error) {
      api.setToken(undefined);
      showError(output, "令牌验证失败", error);
    }
  }

  async function logout(): Promise<void> {
    try {
      await api.logout();
    } catch (error) {
      output.appendLine(`[退出登录] 服务端会话注销失败：${messageOf(error)}`);
    } finally {
      await clearSession();
      vscode.window.showInformationMessage("已退出 Neuro OJ");
    }
  }

  async function handleAuthenticatedError(error: unknown): Promise<void> {
    if (error instanceof ApiError && error.status === 401) {
      await clearSession();
    }
  }

  async function saveSession(token: string, user: User): Promise<void> {
    await context.secrets.store(tokenKey(currentServerUrl), token);
    await context.globalState.update(USER_KEY, user);
    api.setToken(token);
    await setAuthenticated(true);
    onStatusChanged();
  }

  async function clearSession(): Promise<void> {
    const server = currentServerUrl;
    const actor = context.globalState.get<User>(USER_KEY)?.id ?? "";
    await context.secrets.delete(tokenKey(server));
    for (const key of draftKeysToClear(
      context.globalState.keys(),
      server,
      actor,
    )) {
      await context.globalState.update(key, undefined);
    }
    await context.globalState.update(USER_KEY, undefined);
    api.setToken(undefined);
    onSignedOut("请先登录 Neuro OJ");
    await setAuthenticated(false);
    onStatusChanged();
  }

  return {
    initializeApi,
    configureServer,
    ensureAuthenticated,
    login,
    useToken,
    logout,
    handleAuthenticatedError,
    getApi: () => api,
    getServerUrl: () => currentServerUrl,
    getUser: () => context.globalState.get<User>(USER_KEY),
  };
}

async function setAuthenticated(value: boolean): Promise<void> {
  await vscode.commands.executeCommand(
    "setContext",
    "neuroOj.authenticated",
    value,
  );
}

/** 每个服务器使用独立 SecretStorage 槽位，防止切换地址时向新站点发送旧 JWT。 */
function tokenKey(serverUrl: string): string {
  return `neuroOj.token:${serverUrl}`;
}
