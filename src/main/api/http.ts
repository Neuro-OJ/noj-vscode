import * as http from "node:http";
import * as https from "node:https";

export interface HttpRequest {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string | Buffer;
  timeoutMs: number;
}

export interface HttpResponse {
  status: number;
  body: string;
  headers: http.IncomingHttpHeaders;
}

export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>;

/** 校验并规范化用户配置的网站地址。 */
export function normalizeServerUrl(value: string): string {
  const input = value.trim();
  if (!input) {
    throw new Error("请先配置 Neuro OJ 网站地址");
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Neuro OJ 网站地址格式无效");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Neuro OJ 网站地址只支持 HTTP 或 HTTPS");
  }
  if (url.username || url.password) {
    throw new Error("Neuro OJ 网站地址不能包含账号或密码");
  }
  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
}

/** 构造标准 `multipart/form-data` 请求体（表单字段排在文件前，满足流式解析）。 */
export function buildMultipartFormData(
  fields: Record<string, string>,
  file: {
    fieldName: string;
    fileName: string;
    contentType: string;
    data: Buffer;
  },
): { contentType: string; body: Buffer } {
  const boundary = `----NeuroOjBoundary${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const chunks: Buffer[] = [];
  const sanitizeHeaderValue = (raw: string) => raw.replace(/[\r\n"]/g, "_");

  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${sanitizeHeaderValue(name)}"\r\n\r\n${value}\r\n`,
        "utf8",
      ),
    );
  }

  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${sanitizeHeaderValue(file.fieldName)}"; filename="${sanitizeHeaderValue(file.fileName)}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
      "utf8",
    ),
    file.data,
    Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"),
  );

  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}

/** 使用 Node 内置 HTTP 客户端，兼容不提供全局 fetch 的旧版 VS Code。 */
export const nodeHttpTransport: HttpTransport = (request) =>
  new Promise((resolve, reject) => {
    const client = request.url.protocol === "https:" ? https : http;
    const req = client.request(
      request.url,
      {
        method: request.method,
        headers: request.headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 4 * 1024 * 1024) {
            req.destroy(new Error("Neuro OJ 响应超过 4 MiB 限制"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            headers: response.headers,
          });
        });
      },
    );
    req.setTimeout(request.timeoutMs, () => {
      req.destroy(new Error("连接 Neuro OJ 超时"));
    });
    req.on("error", reject);
    if (request.body) req.write(request.body);
    req.end();
  });
