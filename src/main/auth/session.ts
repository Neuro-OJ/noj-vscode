import * as vscode from "vscode";
import { ApiError, NeuroOjApi, type SessionCredential } from "../api/client";
import { getLoopbackHttpAlternative, normalizeServerUrl } from "../api/http";
import type { User } from "../types";
import { messageOf, showError, writeLog } from "../ui/messages";
import { createServerHistory } from "./serverHistory";
import { pickServerUrl } from "./serverPicker";

const COOKIE_SECRET_PREFIX = "cookie ";
const DEFAULT_SERVER_URL = "https://neuro-oj.icu";
const SERVER_HISTORY_KEY = "neuroOj.serverHistory";

interface SessionOptions {
  output: vscode.LogOutputChannel;
  clearDrafts(server: string, actor: string): Promise<void>;
  onAuthenticated(notify?: boolean): Promise<unknown>;
  onSignedOut(message: string): void;
  onStatusChanged(): void;
  onConfigurationError(message: string): void;
}

export function createSession(
  context: vscode.ExtensionContext,
  {
    output,
    clearDrafts,
    onAuthenticated,
    onSignedOut,
    onStatusChanged,
    onConfigurationError,
  }: SessionOptions,
) {
  let api: NeuroOjApi | undefined;
  let currentServerUrl = "";
  let activeUser: User | undefined;
  const serverHistory = createServerHistory(
    vscode.Uri.joinPath(context.globalStorageUri, "server-history").fsPath,
  );

  async function initializeApi(): Promise<void> {
    try {
      const config = vscode.workspace.getConfiguration("neuroOj");
      const serverUrl = normalizeServerUrl(
        config.get<string>("serverUrl", DEFAULT_SERVER_URL),
      );
      currentServerUrl = serverUrl;
      activeUser = undefined;
      const timeoutMs = config.get<number>("requestTimeoutSeconds", 15) * 1000;
      const sessionApi = new NeuroOjApi(serverUrl, timeoutMs);
      api = sessionApi;
      const secret = await context.secrets.get(tokenKey(serverUrl));
      if (api !== sessionApi) return;
      if (secret?.startsWith(COOKIE_SECRET_PREFIX)) {
        sessionApi.setCredential({
          kind: "cookie",
          value: secret.slice(COOKIE_SECRET_PREFIX.length),
        });
      } else {
        sessionApi.setToken(secret);
      }
      if (secret) {
        let user = context.globalState.get<User>(userKey(serverUrl));
        if (!user) {
          // 旧版本只保存一个未按服务器区分的用户，使用已有凭据确认身份。
          try {
            user = await sessionApi.currentUser();
            if (api !== sessionApi) return;
            await context.globalState.update(userKey(serverUrl), user);
          } catch (error) {
            if (api !== sessionApi) return;
            if (sessionApi.isCurrentUnauthorized(error)) {
              await clearSession();
              return;
            }
            writeLog(
              output,
              "warn",
              "Auth",
              `恢复会话失败：${messageOf(error)}`,
            );
          }
        }
        if (api !== sessionApi) return;
        activeUser = user;
      }
      const authenticated = Boolean(activeUser);
      await setAuthenticated(authenticated);
      if (api !== sessionApi) return;
      onStatusChanged();
      if (authenticated) {
        await onAuthenticated(false);
      } else {
        onSignedOut(
          secret ? "无法恢复会话，请重新登录 Neuro OJ" : "请先登录 Neuro OJ",
        );
      }
    } catch (error) {
      api = undefined;
      currentServerUrl = "";
      activeUser = undefined;
      await setAuthenticated(false);
      onConfigurationError(`服务器配置错误：${messageOf(error)}`);
    }
  }

  async function configureServer(): Promise<void> {
    try {
      const legacyHistory = context.globalState.get<string[]>(
        SERVER_HISTORY_KEY,
        [],
      );
      const history = await serverHistory
        .read(legacyHistory)
        .catch((error: unknown) => {
          writeLog(
            output,
            "warn",
            "Auth",
            `读取服务器历史失败：${messageOf(error)}`,
          );
          return legacyHistory;
        });
      let serverUrl = await pickServerUrl(history);
      if (!serverUrl) return;

      const config = vscode.workspace.getConfiguration("neuroOj");
      const timeoutMs = config.get<number>("requestTimeoutSeconds", 15) * 1000;
      while (true) {
        try {
          const probe = new NeuroOjApi(serverUrl, timeoutMs);
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: "正在连接 Neuro OJ…",
            },
            () => probe.checkConnection(),
          );
          break;
        } catch (error) {
          const message = `暂时无法连接 ${serverUrl}\n${messageOf(error)}`;
          writeLog(output, "warn", "Auth", message);
          const httpAlternative = getLoopbackHttpAlternative(serverUrl, error);
          const action = await vscode.window.showWarningMessage(
            httpAlternative
              ? `本机端口可能使用 HTTP。可尝试 ${httpAlternative}`
              : message,
            ...(httpAlternative ? ["改用 HTTP"] : []),
            "仍然保存",
            "取消",
          );
          if (action === "改用 HTTP" && httpAlternative) {
            serverUrl = httpAlternative;
            continue;
          }
          if (action !== "仍然保存") return;
          break;
        }
      }
      await config.update(
        "serverUrl",
        serverUrl,
        vscode.ConfigurationTarget.Global,
      );
      try {
        await serverHistory.save(serverUrl);
      } catch (error) {
        writeLog(
          output,
          "warn",
          "Auth",
          `保存服务器历史失败：${messageOf(error)}`,
        );
      }
      await initializeApi();
      vscode.window.showInformationMessage(
        `Neuro OJ 服务器已设置为 ${serverUrl}`,
      );
    } catch (error) {
      showError(output, "Auth", "服务器地址不可用", error);
    }
  }

  async function ensureAuthenticated(): Promise<boolean> {
    if (activeUser) return true;
    const action = await vscode.window.showWarningMessage(
      "请先登录 Neuro OJ",
      "登录",
      "使用令牌",
    );
    if (action === "登录") await login();
    if (action === "使用令牌") await useToken();
    return Boolean(activeUser);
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

    const sessionApi = api;
    if (!sessionApi) {
      showError(
        output,
        "Auth",
        "登录失败",
        new Error("服务器配置错误，请先配置有效的 Neuro OJ 服务器地址"),
      );
      return;
    }
    try {
      let result: Awaited<ReturnType<NeuroOjApi["login"]>>;
      try {
        result = await sessionApi.login(loginName, password);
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
        if (api !== sessionApi) {
          throw new Error("服务器地址已改变，请重新登录");
        }
        result = await sessionApi.login(loginName, password, code);
      }
      if (result.user.must_change_password) {
        throw new Error("账号需要先在 Neuro OJ 网站修改初始密码");
      }
      await saveSession(sessionApi, result.credential, result.user);
      vscode.window.showInformationMessage(
        `已登录 Neuro OJ：${result.user.username}`,
      );
      await onAuthenticated();
    } catch (error) {
      showError(output, "Auth", "登录失败", error);
    }
  }

  async function useToken(): Promise<void> {
    const sessionApi = api;
    const sessionRevision = sessionApi?.sessionRevision;
    const input = await vscode.window.showInputBox({
      title: "使用 Neuro OJ 访问令牌",
      prompt: "令牌只会保存在系统加密凭据存储中",
      password: true,
      ignoreFocusOut: true,
    });
    const token = input?.trim();
    if (!token) return;

    try {
      if (!sessionApi) {
        throw new Error("服务器配置错误，请先配置有效的 Neuro OJ 服务器地址");
      }
      if (api !== sessionApi) {
        throw new Error("服务器地址已改变，请重新验证令牌");
      }
      const user = await sessionApi.validateToken(token);
      if (
        api !== sessionApi ||
        sessionApi.sessionRevision !== sessionRevision
      ) {
        throw new Error("服务器地址或登录状态已改变，请重新验证令牌");
      }
      if (user.must_change_password) {
        throw new Error("账号需要先在 Neuro OJ 网站修改初始密码");
      }
      await saveSession(sessionApi, { kind: "bearer", value: token }, user);
      vscode.window.showInformationMessage(
        `访问令牌有效，已登录：${user.username}`,
      );
      await onAuthenticated();
    } catch (error) {
      showError(output, "Auth", "令牌验证失败", error);
    }
  }

  async function logout(): Promise<void> {
    const sessionApi = api;
    const revision = sessionApi?.sessionRevision;
    if (!sessionApi) return;
    try {
      await sessionApi.logout();
    } catch (error) {
      writeLog(
        output,
        "warn",
        "Auth",
        `服务端会话注销失败：${messageOf(error)}`,
      );
    } finally {
      if (api === sessionApi && sessionApi.sessionRevision === revision) {
        await clearSession();
        vscode.window.showInformationMessage("已退出 Neuro OJ");
      }
    }
  }

  async function handleAuthenticatedError(error: unknown): Promise<void> {
    if (api?.isCurrentUnauthorized(error)) {
      await clearSession();
    }
  }

  async function saveSession(
    sessionApi: NeuroOjApi,
    credential: SessionCredential,
    user: User,
  ): Promise<void> {
    if (api !== sessionApi) throw new Error("服务器地址已改变，请重新登录");
    const server = currentServerUrl;
    const secret =
      credential.kind === "cookie"
        ? COOKIE_SECRET_PREFIX + credential.value
        : credential.value;
    await context.secrets.store(tokenKey(server), secret);
    if (api !== sessionApi) throw new Error("服务器地址已改变，请重新登录");
    await context.globalState.update(userKey(server), user);
    if (api !== sessionApi) throw new Error("服务器地址已改变，请重新登录");
    sessionApi.setCredential(credential);
    activeUser = user;
    await setAuthenticated(true);
    onStatusChanged();
  }

  async function clearSession(): Promise<void> {
    const sessionApi = api;
    if (!sessionApi) return;
    const server = currentServerUrl;
    const actor = activeUser?.id ?? "";
    activeUser = undefined;
    sessionApi.setCredential(undefined);
    const revision = sessionApi.sessionRevision;
    await context.secrets.delete(tokenKey(server));
    try {
      await clearDrafts(server, actor);
    } catch (error) {
      writeLog(output, "warn", "Auth", "清理模板草稿失败：" + messageOf(error));
    }
    if (api !== sessionApi || sessionApi.sessionRevision !== revision) return;
    await context.globalState.update(userKey(server), undefined);
    if (api !== sessionApi || sessionApi.sessionRevision !== revision) return;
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
    getApi: () => api as NeuroOjApi,
    getServerUrl: () => currentServerUrl,
    getUser: () => activeUser,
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

function userKey(serverUrl: string): string {
  return `neuroOj.user:${serverUrl}`;
}
