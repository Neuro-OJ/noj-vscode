import type {
  CreatedSubmission,
  Domain,
  DomainProblem,
  DomainProblemDetail,
  Problem,
  SelfTestCaseInput,
  SelfTestCreated,
  SelfTestDetail,
  SubmissionDetail,
  User,
} from "../types";
import {
  buildMultipartFormData,
  type HttpResponse,
  type HttpTransport,
  nodeHttpTransport,
  normalizeServerUrl,
} from "./http";

export type SessionCredential = {
  kind: "bearer" | "cookie";
  value: string;
};

interface ErrorEnvelope {
  error?:
    | string
    | {
        code?: string;
        message?: string;
        details?: unknown;
      };
  code?: string;
  message?: string;
  request_id?: string;
}

/** 带服务端错误码和请求编号的 API 异常。 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Neuro OJ 公开 REST API 客户端。 */
export class NeuroOjApi {
  private credential: SessionCredential | undefined;
  private credentialRevision = 0;
  private readonly unauthorizedRevisions = new WeakMap<ApiError, number>();

  constructor(
    private readonly serverUrl: string,
    private readonly timeoutMs: number,
    private readonly transport: HttpTransport = nodeHttpTransport,
  ) {}

  get sessionRevision(): number {
    return this.credentialRevision;
  }

  setToken(token: string | undefined): void {
    const normalized = token?.trim() || undefined;
    this.setCredential(
      normalized ? { kind: "bearer", value: normalized } : undefined,
    );
  }

  setCredential(credential: SessionCredential | undefined): void {
    if (
      this.credential?.kind !== credential?.kind ||
      this.credential?.value !== credential?.value
    ) {
      this.credentialRevision++;
    }
    this.credential = credential;
  }

  async login(
    login: string,
    password: string,
    code?: string,
  ): Promise<{ user: User; credential: SessionCredential }> {
    const { payload, headers } = await this.requestJson<{
      data?: { user?: User; token?: string };
    }>("/api/v1/auth/login", {
      method: "POST",
      body: { login, password, ...(code ? { code } : {}) },
      authenticated: false,
    });
    const { user, token } = payload?.data ?? {};
    if (user && typeof token === "string" && token.trim()) {
      return { user, credential: { kind: "bearer", value: token.trim() } };
    }
    const cookie = findSessionCookie(headers["set-cookie"], this.serverUrl);
    if (user && cookie) {
      return { user, credential: { kind: "cookie", value: cookie } };
    }
    throw new Error("Neuro OJ 登录响应缺少用户信息或会话凭据");
  }

  async currentUser(): Promise<User> {
    const response = await this.request<{ data: User }>("/api/v1/auth/me");
    return response.data;
  }

  async validateToken(token: string): Promise<User> {
    const candidate = new NeuroOjApi(
      this.serverUrl,
      this.timeoutMs,
      this.transport,
    );
    candidate.setToken(token);
    return candidate.currentUser();
  }

  isCurrentUnauthorized(error: unknown): boolean {
    return (
      error instanceof ApiError &&
      this.unauthorizedRevisions.get(error) === this.credentialRevision
    );
  }

  async logout(): Promise<void> {
    await this.request("/api/v1/auth/logout", { method: "POST" });
  }

  /** 通过公开站点端点验证服务器地址，无需登录或发送已有令牌。 */
  async checkConnection(): Promise<void> {
    await this.request("/api/v1/instance", {
      authenticated: false,
    });
  }

  async domains(): Promise<Domain[]> {
    return (await this.request<{ data: Domain[] }>("/api/v1/me/domains")).data;
  }

  async domainProblems(slug: string): Promise<Problem[]> {
    const items: Problem[] = [];
    for (let page = 1; ; page++) {
      const result = await this.request<{
        items: DomainProblem[];
        total: number;
      }>(
        `/api/v1/domains/${encodeURIComponent(
          slug,
        )}/problems?page=${page}&limit=100`,
      );
      for (const problem of result.items) {
        if (problem.kind === "objective") continue;
        if (problem.submission_mode === "ui") continue;
        const reference =
          problem.reference?.display_ref || problem.reference?.qualified_ref;
        if (!reference) {
          throw new Error(`题目「${problem.title}」缺少公开题号`);
        }
        items.push({
          id: reference,
          display_id: reference,
          title: problem.title,
          difficulty: "",
          is_objective: false,
          submission_mode:
            problem.submission_mode === "artifact" ||
            problem.submission_mode === "prediction"
              ? problem.submission_mode
              : "code",
        });
      }
      if (page * 100 >= result.total || result.items.length === 0) return items;
    }
  }

  async domainProblem(
    slug: string,
    reference: string,
  ): Promise<DomainProblemDetail> {
    return await this.request<DomainProblemDetail>(
      domainProblemPath(slug, reference),
    );
  }

  async submitDomainCode(
    slug: string,
    reference: string,
    code: string,
    fileName: string,
    versionId: string,
  ): Promise<CreatedSubmission> {
    return (
      await this.request<{ data: CreatedSubmission }>(
        `/api/v1/domains/${encodeURIComponent(slug)}/submissions`,
        {
          method: "POST",
          body: {
            problem_ref: reference,
            language: "python3",
            code,
            file_name: fileName,
            version_id: versionId,
          },
        },
      )
    ).data;
  }

  /** 提交多文件 ZIP 产物（multipart/form-data）。 */
  async submitDomainArtifact(
    slug: string,
    reference: string,
    zipBuffer: Buffer,
    fileName: string,
    versionId: string,
  ): Promise<CreatedSubmission> {
    return await this.submitDomainMultipart(
      slug,
      reference,
      zipBuffer,
      fileName,
      versionId,
      "application/zip",
    );
  }

  /** 提交单文件预测结果（prediction 模式，multipart/form-data）。 */
  async submitDomainPrediction(
    slug: string,
    reference: string,
    fileBuffer: Buffer,
    fileName: string,
    versionId: string,
  ): Promise<CreatedSubmission> {
    return await this.submitDomainMultipart(
      slug,
      reference,
      fileBuffer,
      fileName,
      versionId,
      "application/octet-stream",
    );
  }

  private async submitDomainMultipart(
    slug: string,
    reference: string,
    fileBuffer: Buffer,
    fileName: string,
    versionId: string,
    contentType: string,
  ): Promise<CreatedSubmission> {
    const multipart = buildMultipartFormData(
      {
        problem_ref: reference,
        version_id: versionId,
      },
      {
        fieldName: "file",
        fileName,
        contentType,
        data: fileBuffer,
      },
    );
    return (
      await this.requestRaw<{ data: CreatedSubmission }>(
        `/api/v1/domains/${encodeURIComponent(slug)}/submissions`,
        {
          method: "POST",
          headers: {
            "Content-Type": multipart.contentType,
            "Content-Length": String(multipart.body.length),
          },
          body: multipart.body,
        },
      )
    ).payload.data;
  }

  async domainSubmission(slug: string, id: string): Promise<SubmissionDetail> {
    return (
      await this.request<{ data: SubmissionDetail }>(
        `/api/v1/domains/${encodeURIComponent(slug)}/submissions/${encodeURIComponent(
          id,
        )}`,
      )
    ).data;
  }

  /** 读取提交结构化反馈；若后端尚未开启该接口（404）返回 `null` 以便优雅回退。 */
  async domainSubmissionFeedback(
    slug: string,
    id: string,
  ): Promise<Record<string, unknown> | null> {
    return await this.requestOptionalFeedback(
      `/api/v1/domains/${encodeURIComponent(slug)}/submissions/${encodeURIComponent(
        id,
      )}/feedback`,
    );
  }

  /** 发起云端自测。 */
  async createDomainSelfTest(
    slug: string,
    reference: string,
    input: {
      code: string;
      language?: string;
      file_name?: string;
      version_id?: string;
      cases?: SelfTestCaseInput[];
    },
  ): Promise<SelfTestCreated> {
    return (
      await this.request<{ data: SelfTestCreated }>(
        `${domainProblemPath(slug, reference)}/self-tests`,
        {
          method: "POST",
          body: {
            code: input.code,
            language: input.language ?? "python3",
            ...(input.file_name ? { file_name: input.file_name } : {}),
            ...(input.version_id ? { version_id: input.version_id } : {}),
            ...(input.cases ? { cases: input.cases } : {}),
          },
        },
      )
    ).data;
  }

  /** 查询云端自测详情。 */
  async domainSelfTest(slug: string, id: string): Promise<SelfTestDetail> {
    return (
      await this.request<{ data: SelfTestDetail }>(
        `/api/v1/domains/${encodeURIComponent(slug)}/self-tests/${encodeURIComponent(
          id,
        )}`,
      )
    ).data;
  }

  /** 读取云端自测结构化反馈；404 时优雅回退返回 `null`。 */
  async domainSelfTestFeedback(
    slug: string,
    id: string,
  ): Promise<Record<string, unknown> | null> {
    return await this.requestOptionalFeedback(
      `/api/v1/domains/${encodeURIComponent(slug)}/self-tests/${encodeURIComponent(
        id,
      )}/feedback`,
    );
  }

  async domainTemplate(
    slug: string,
    reference: string,
    versionId: string,
  ): Promise<{ version_id: string; template_content: string | null }> {
    const path = `${domainProblemPath(slug, reference)}/template`;
    return (
      await this.request<{
        data: { version_id: string; template_content: string | null };
      }>(`${path}?version_id=${encodeURIComponent(versionId)}`)
    ).data;
  }

  async domainVersions(
    slug: string,
    reference: string,
    page = 1,
  ): Promise<{
    items: Array<{
      version_id: string;
      version: number;
      change_note: string | null;
      published_at: string;
    }>;
    total: number;
    page: number;
    limit: number;
    answer_version_id: string;
  }> {
    return await this.request(
      `${domainProblemPath(slug, reference)}/versions?page=${page}&limit=20`,
    );
  }

  async submitCode(
    slug: string,
    reference: string,
    code: string,
    fileName: string,
    versionId: string,
  ): Promise<CreatedSubmission> {
    return await this.submitDomainCode(
      slug,
      reference,
      code,
      fileName,
      versionId,
    );
  }

  private async requestOptionalFeedback(
    path: string,
  ): Promise<Record<string, unknown> | null> {
    try {
      const response = await this.request<
        {
          data?: Record<string, unknown>;
        } & Record<string, unknown>
      >(path);
      if (response && typeof response === "object") {
        return response.data && typeof response.data === "object"
          ? response.data
          : response;
      }
      return null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  private async request<T>(
    path: string,
    options: {
      method?: string;
      body?: Record<string, unknown>;
      authenticated?: boolean;
    } = {},
  ): Promise<T> {
    return (await this.requestJson<T>(path, options)).payload;
  }

  private async requestJson<T>(
    path: string,
    options: {
      method?: string;
      body?: Record<string, unknown>;
      authenticated?: boolean;
    },
  ) {
    const body = options.body ? JSON.stringify(options.body) : undefined;
    const headers: Record<string, string> = {};
    if (body) headers["Content-Type"] = "application/json";
    return await this.requestRaw<T>(path, {
      method: options.method ?? "GET",
      headers,
      body,
      authenticated: options.authenticated,
    });
  }

  private async requestRaw<T>(
    path: string,
    options: {
      method?: string;
      headers?: Record<string, string>;
      body?: string | Buffer;
      authenticated?: boolean;
    } = {},
  ): Promise<{ payload: T; headers: HttpResponse["headers"] }> {
    const authenticated = options.authenticated !== false;
    const credentialRevision = this.credentialRevision;
    if (authenticated && !this.credential) {
      throw new ApiError("请先登录 Neuro OJ", 401, "AUTH_REQUIRED");
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      ...options.headers,
    };
    if (authenticated && this.credential?.kind === "bearer") {
      headers.Authorization = `Bearer ${this.credential.value}`;
    } else if (authenticated && this.credential?.kind === "cookie") {
      headers.Cookie = this.credential.value;
    }

    const request = {
      url: new URL(path, `${normalizeServerUrl(this.serverUrl)}/`),
      method: options.method ?? "GET",
      headers,
      body: options.body,
      timeoutMs: this.timeoutMs,
    };
    const response = await this.transport(request)
      .catch((error: unknown) => {
        if (
          request.method === "GET" &&
          request.url.protocol === "https:" &&
          error instanceof Error &&
          (error as NodeJS.ErrnoException).code === "ECONNRESET" &&
          error.message ===
            "Client network socket disconnected before secure TLS connection was established"
        ) {
          return this.transport(request);
        }
        throw error;
      })
      .catch((error: unknown) => {
        if (
          request.url.protocol === "https:" &&
          error instanceof Error &&
          /TLSV1_ALERT_UNRECOGNIZED_NAME|SSL alert number 112\b/i.test(
            `${(error as NodeJS.ErrnoException).code ?? ""} ${error.message}`,
          )
        ) {
          throw new Error(
            `TLS 握手失败：对端不识别服务器名称（SNI 112）。请检查代理或服务器的 HTTPS 域名配置。目标地址 ${request.url.origin}`,
          );
        }
        throw error;
      });

    let payload: unknown = undefined;
    if (response.body) {
      try {
        payload = JSON.parse(response.body);
      } catch {
        if (response.status >= 200 && response.status < 300) {
          throw new ApiError("Neuro OJ 返回了无法解析的响应", response.status);
        }
      }
    }

    if (response.status < 200 || response.status >= 300) {
      const error = (payload ?? {}) as ErrorEnvelope;
      const nestedError =
        typeof error.error === "object" ? error.error : undefined;
      const apiError = new ApiError(
        nestedError?.message ??
          (typeof error.error === "string" ? error.error : undefined) ??
          error.message ??
          `请求失败（HTTP ${response.status}）`,
        response.status,
        nestedError?.code ?? error.code,
        error.request_id,
      );
      if (authenticated && response.status === 401) {
        this.unauthorizedRevisions.set(apiError, credentialRevision);
      }
      throw apiError;
    }

    return { payload: payload as T, headers: response.headers };
  }
}

function domainProblemPath(slug: string, reference: string): string {
  // 冒号在路径段内是合法字符，保留来源域题号的分隔符。
  const segment = encodeURIComponent(reference).replace(/%3A/g, ":");
  return `/api/v1/domains/${encodeURIComponent(slug)}/problems/${segment}`;
}

function findSessionCookie(
  cookies: string[] | undefined,
  serverUrl: string,
): string | undefined {
  for (const header of cookies ?? []) {
    const [pair, ...attributes] = header.split(";").map((part) => part.trim());
    if (!/^[\w.-]+:token=[\w.%~-]+$/.test(pair)) continue;
    const flags = attributes.map((attribute) => attribute.toLowerCase());
    if (!flags.includes("httponly") || !flags.includes("path=/")) continue;
    if (
      flags.includes("secure") &&
      !normalizeServerUrl(serverUrl).startsWith("https://")
    ) {
      continue;
    }
    return pair;
  }
  return undefined;
}
