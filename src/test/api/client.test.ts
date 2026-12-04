import assert from "node:assert/strict";
import test from "node:test";
import { ApiError, NeuroOjApi } from "../../main/api/client";
import {
  getLoopbackHttpAlternative,
  type HttpRequest,
  type HttpResponse,
  normalizeServerUrl,
} from "../../main/api/http";

function json(status: number, value: unknown): HttpResponse {
  return { status, body: JSON.stringify(value), headers: {} };
}

test("normalizeServerUrl 接受省略协议的网站地址并保留显式协议", () => {
  const addresses = [
    [" neuro-oj.icu/ ", "https://neuro-oj.icu"],
    ["noj.example.com:8443", "https://noj.example.com:8443"],
    ["//noj.example.com", "https://noj.example.com"],
    ["localhost:3000", "http://localhost:3000"],
    ["127.0.0.1:3000", "http://127.0.0.1:3000"],
    ["[::1]:443", "http://[::1]:443"],
    ["192.168.1.10:8443", "https://192.168.1.10:8443"],
    ["http://noj.example.com:8080", "http://noj.example.com:8080"],
    ["https://localhost:8443", "https://localhost:8443"],
    ["https\\://127.0.0.1:3000", "https://127.0.0.1:3000"],
  ];
  for (const [input, expected] of addresses) {
    assert.equal(normalizeServerUrl(input), expected, input);
  }
});

test("仅为发生 TLS 协议错误的本机 HTTPS 地址建议同一端口的 HTTP", () => {
  const wrongVersion = Object.assign(
    new Error("write EPROTO: SSL routines:wrong version number"),
    { code: "EPROTO" },
  );
  assert.equal(
    getLoopbackHttpAlternative("https://127.0.0.1:3000", wrongVersion),
    "http://127.0.0.1:3000",
  );
  const windowsWrongVersion = Object.assign(
    new Error("write EPROTO: OPENSSL_internal:WRONG_VERSION_NUMBER"),
    { code: "EPROTO" },
  );
  assert.equal(
    getLoopbackHttpAlternative("https://127.0.0.1:3000", windowsWrongVersion),
    "http://127.0.0.1:3000",
  );
  assert.equal(
    getLoopbackHttpAlternative("https://[::1]", wrongVersion),
    "http://[::1]:443",
  );
  assert.equal(
    getLoopbackHttpAlternative("https://neuro-oj.icu", wrongVersion),
    undefined,
  );
  assert.equal(
    getLoopbackHttpAlternative("http://localhost:3000", wrongVersion),
    undefined,
  );
  const certificateError = Object.assign(new Error("certificate has expired"), {
    code: "CERT_HAS_EXPIRED",
  });
  assert.equal(
    getLoopbackHttpAlternative("https://localhost:3000", certificateError),
    undefined,
  );
});

test("normalizeServerUrl 规范化尾部斜杠并拒绝无效地址及凭据", () => {
  assert.equal(
    normalizeServerUrl(" https://noj.example.com/// "),
    "https://noj.example.com",
  );
  assert.throws(() => normalizeServerUrl("\\"), /格式无效/);
  assert.throws(() => normalizeServerUrl("/problems/1001"), /格式无效/);
  assert.throws(() => normalizeServerUrl("noj.example.com:99999"), /格式无效/);
  assert.throws(() => normalizeServerUrl("ftp://noj.example.com"), /HTTP/);
  assert.throws(
    () => normalizeServerUrl("https://user:pass@noj.example.com"),
    /账号或密码/,
  );
  assert.throws(
    () => normalizeServerUrl("user:pass@noj.example.com"),
    /账号或密码/,
  );
});

test("login 使用公开登录端点且不携带 Authorization", async () => {
  let captured: HttpRequest | undefined;
  const api = new NeuroOjApi(
    "https://noj.example.com",
    5000,
    async (request) => {
      captured = request;
      return json(200, {
        data: { user: { id: "u1", username: "alice" }, token: "jwt" },
      });
    },
  );

  const result = await api.login("alice", "secret", "123456");
  assert.deepEqual(result.credential, { kind: "bearer", value: "jwt" });
  assert.equal(captured?.url.pathname, "/api/v1/auth/login");
  assert.equal(captured?.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(String(captured?.body ?? "{}")), {
    login: "alice",
    password: "secret",
    code: "123456",
  });
});

test("网站登录使用 HTTP-only 会话 Cookie 访问后续 API", async () => {
  const requests: HttpRequest[] = [];
  const user = { id: "u1", username: "alice" };
  const api = new NeuroOjApi("noj.example.com", 5000, async (request) => {
    requests.push(request);
    if (request.url.pathname === "/api/v1/auth/login") {
      return {
        ...json(200, { data: { user } }),
        headers: {
          "set-cookie": [
            "school:session=profile; Path=/; Secure",
            "school:token=new.session.jwt; Path=/; Secure; HttpOnly",
          ],
        },
      };
    }
    return json(200, { data: user });
  });
  api.setToken("old-token");

  const { credential } = await api.login("alice", "secret");
  assert.equal(requests[0].url.origin, "https://noj.example.com");
  assert.equal(requests[0].headers.Cookie, undefined);
  assert.equal(requests[0].headers.Authorization, undefined);
  api.setCredential(credential);
  assert.equal((await api.currentUser()).username, "alice");
  assert.equal(requests[1].headers.Cookie, "school:token=new.session.jwt");
  assert.equal(requests[1].headers.Authorization, undefined);
  await api.checkConnection();
  assert.equal(requests[2].headers.Cookie, undefined);
});

test("HTTP 连接拒绝 Secure 登录 Cookie", async () => {
  const api = new NeuroOjApi("localhost:3000", 5000, async () => ({
    ...json(200, { data: { user: { id: "u1", username: "alice" } } }),
    headers: { "set-cookie": ["noj:token=session; Path=/; Secure; HttpOnly"] },
  }));
  await assert.rejects(() => api.login("alice", "secret"), /缺少.*会话凭据/);
});

test("submitCode 使用显式工作空间提交 DTO", async () => {
  let captured: HttpRequest | undefined;
  const api = new NeuroOjApi(
    "https://noj.example.com",
    5000,
    async (request) => {
      captured = request;
      return json(201, { data: { id: "s1", status: "judging" } });
    },
  );
  api.setToken("jwt-token");

  await api.submitCode(
    "school",
    "1001",
    "print('ok')",
    "submission.py",
    "version-1",
  );
  assert.equal(captured?.headers.Authorization, "Bearer jwt-token");
  assert.equal(captured?.url.pathname, "/api/v1/domains/school/submissions");
  assert.deepEqual(JSON.parse(String(captured?.body ?? "{}")), {
    problem_ref: "1001",
    language: "python3",
    code: "print('ok')",
    file_name: "submission.py",
    version_id: "version-1",
  });
});

test("currentUser 读取 auth/me 的扁平 data 响应", async () => {
  const api = new NeuroOjApi("https://noj.example.com", 5000, async () =>
    json(200, { data: { id: "u1", username: "alice", permissions: [] } }),
  );
  api.setToken("jwt");

  const user = await api.currentUser();
  assert.equal(user.username, "alice");
});

test("试用无效令牌保留原凭据和会话版本", async () => {
  const api = new NeuroOjApi(
    "https://noj.example.com",
    5000,
    async (request) =>
      request.headers.Authorization === "Bearer active-token"
        ? json(200, { data: { id: "u1", username: "alice" } })
        : json(401, { error: "无效令牌" }),
  );
  api.setToken("active-token");
  const revision = api.sessionRevision;
  await assert.rejects(() => api.validateToken("bad-token"), /无效令牌/);
  assert.equal(api.sessionRevision, revision);
  assert.equal((await api.currentUser()).username, "alice");
});

test("只有当前客户端和凭据版本的 401 会使会话失效", async () => {
  const unauthorized = json(401, { error: "会话过期" });
  let respond!: (response: HttpResponse) => void;
  const delayed = new Promise<HttpResponse>((resolve) => {
    respond = resolve;
  });
  const api = new NeuroOjApi(
    "https://noj.example.com",
    5000,
    async (request) =>
      request.headers.Authorization === "Bearer old-token"
        ? delayed
        : unauthorized,
  );
  api.setToken("old-token");
  const oldError = api.currentUser().catch((error: unknown) => error);
  api.setToken("new-token");
  respond(unauthorized);
  assert.equal(api.isCurrentUnauthorized(await oldError), false);
  const currentError = await api.currentUser().catch((error: unknown) => error);
  assert.equal(api.isCurrentUnauthorized(currentError), true);
  const otherApi = new NeuroOjApi("https://other.example.com", 5000);
  otherApi.setToken("other-token");
  assert.equal(otherApi.isCurrentUnauthorized(currentError), false);
});

test("checkConnection 支持不带协议的域名且不携带已有令牌", async () => {
  let captured: HttpRequest | undefined;
  const api = new NeuroOjApi("noj.example.com:8443", 5000, async (request) => {
    captured = request;
    return json(200, { data: [], total: 0, page: 1, limit: 1 });
  });
  api.setToken("server-a-token");

  await api.checkConnection();
  assert.equal(captured?.headers.Authorization, undefined);
  assert.equal(captured?.url.origin, "https://noj.example.com:8443");
  assert.equal(captured?.url.pathname, "/api/v1/instance");
});

test("HTTPS 读取遇到 TLS 握手断连最多重试一次，提交不重试", async () => {
  const disconnect = Object.assign(
    new Error(
      "Client network socket disconnected before secure TLS connection was established",
    ),
    { code: "ECONNRESET" },
  );
  const requests: HttpRequest[] = [];
  const api = new NeuroOjApi(
    "https://noj.example.com",
    5000,
    async (request) => {
      requests.push(request);
      if (requests.length !== 2) throw disconnect;
      return json(200, { version_id: "v1", version: 1, content: {} });
    },
  );
  api.setToken("token");

  assert.equal((await api.domainProblem("school", "main:1001")).version, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  await assert.rejects(
    () => api.domainProblem("school", "main:1001"),
    disconnect,
  );
  assert.equal(requests.length, 4);
  await assert.rejects(
    () => api.submitCode("school", "main:1001", "pass", "solution.py", "v1"),
    disconnect,
  );
  assert.equal(requests.length, 5);
});

test("TLS SNI 告警显示目标服务器，且不会自动重试", async () => {
  let attempts = 0;
  const api = new NeuroOjApi("https://noj.example.com", 5000, async () => {
    attempts++;
    throw Object.assign(
      new Error(
        "write EPROTO: TLSV1_ALERT_UNRECOGNIZED_NAME: SSL alert number 112",
      ),
      { code: "EPROTO" },
    );
  });

  await assert.rejects(
    () => api.checkConnection(),
    /SNI 112.*目标地址 https:\/\/noj\.example\.com$/,
  );
  assert.equal(attempts, 1);
});

test("API 错误保留服务端错误码与请求编号", async () => {
  const api = new NeuroOjApi("https://noj.example.com", 5000, async () =>
    json(400, {
      error: "需要两步验证码",
      code: "TFA_REQUIRED",
      request_id: "req-1",
    }),
  );

  await assert.rejects(
    () => api.login("alice", "secret"),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, "TFA_REQUIRED");
      assert.equal(error.requestId, "req-1");
      assert.equal(error.message, "需要两步验证码");
      return true;
    },
  );
});
