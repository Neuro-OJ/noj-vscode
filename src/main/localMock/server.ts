import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as path from "node:path";
import type { LlmTraceEntry, MockLlmConfig } from "../types";

/** 粗略估算文本 Token 数（约 4 字符 = 1 token）。 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(Buffer.byteLength(text, "utf8") / 4));
}

/** 读取工作区 `.noj/mock-llm.json` 配置（不存在时返回空配置）。 */
export async function loadMockLlmConfig(
  workspaceRoot: string | undefined,
): Promise<MockLlmConfig> {
  if (!workspaceRoot) return {};
  const target = path.join(workspaceRoot, ".noj", "mock-llm.json");
  try {
    const raw = await fs.readFile(target, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as MockLlmConfig;
  } catch {
    return {};
  }
}

function matchMockRule(
  promptText: string,
  config: MockLlmConfig,
): { reply: string; delayMs: number; model?: string } {
  const lower = promptText.toLowerCase();
  for (const rule of config.rules ?? []) {
    if (!rule || typeof rule.reply !== "string") continue;
    if (!rule.match || lower.includes(rule.match.toLowerCase())) {
      return {
        reply: rule.reply,
        delayMs: rule.delayMs ?? config.defaultDelayMs ?? 0,
        model: rule.model,
      };
    }
  }
  const reply =
    config.defaultReply ??
    `[Neuro OJ Mock LLM] ${promptText.trim().slice(0, 200) || "ok"}`;
  return { reply, delayMs: config.defaultDelayMs ?? 0 };
}

function extractChatPromptText(body: Record<string, unknown>): string {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (messages.length > 0) {
    return messages
      .map((msg) => {
        if (!msg || typeof msg !== "object") return "";
        const content = (msg as Record<string, unknown>).content;
        if (typeof content === "string") return content;
        if (Array.isArray(content)) {
          return content
            .map((part) =>
              part && typeof part === "object"
                ? String((part as Record<string, unknown>).text ?? "")
                : "",
            )
            .join(" ");
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (typeof body.input === "string") return body.input;
  return JSON.stringify(body.input ?? "");
}

export interface LocalLlmMockServer {
  readonly port: number;
  readonly baseUrl: string;
  getTraces(): LlmTraceEntry[];
  close(): Promise<void>;
}

/** 启动内置轻量 OpenAI-compatible Mock HTTP Server 并记录调用 Trace。 */
export async function startLocalLlmMockServer(
  config: MockLlmConfig = {},
): Promise<LocalLlmMockServer> {
  const serverStartAt = Date.now();
  const traces: LlmTraceEntry[] = [];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          data: [
            {
              id: "mock-gpt-4o-mini",
              object: "model",
              owned_by: "neuro-oj-mock",
            },
          ],
        }),
      );
      return;
    }

    const isChat =
      req.method === "POST" &&
      (url.pathname === "/v1/chat/completions" ||
        url.pathname === "/chat/completions");
    const isResponses =
      req.method === "POST" && url.pathname === "/v1/responses";

    if (!isChat && !isResponses) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Mock route not found" } }));
      return;
    }

    const reqStart = Date.now();
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
        string,
        unknown
      >;
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
      return;
    }

    const promptText = extractChatPromptText(body);
    const matched = matchMockRule(promptText, config);
    if (matched.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, matched.delayMs));
    }

    const model =
      matched.model ??
      (typeof body.model === "string" && body.model
        ? body.model
        : "mock-gpt-4o-mini");
    const promptTokens = estimateTokens(promptText);
    const completionTokens = estimateTokens(matched.reply);
    const totalTokens = promptTokens + completionTokens;
    const durationMs = Math.max(1, Date.now() - reqStart);

    traces.push({
      index: traces.length + 1,
      model,
      startedAtMs: Math.max(0, reqStart - serverStartAt),
      durationMs,
      promptTokens,
      completionTokens,
      totalTokens,
      status: "ok",
      requestPreview: promptText.slice(0, 400),
      responsePreview: matched.reply.slice(0, 400),
    });

    if (isResponses) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: `resp_mock_${traces.length}`,
          object: "response",
          model,
          output_text: matched.reply,
          usage: {
            input_tokens: promptTokens,
            output_tokens: completionTokens,
            total_tokens: totalTokens,
          },
        }),
      );
      return;
    }

    if (body.stream === true) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      const chunkPayload = {
        id: `chatcmpl_mock_${traces.length}`,
        object: "chat.completion.chunk",
        model,
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: matched.reply },
            finish_reason: "stop",
          },
        ],
      };
      res.write(`data: ${JSON.stringify(chunkPayload)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        id: `chatcmpl_mock_${traces.length}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: matched.reply },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: totalTokens,
        },
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("无法获取本地 Mock HTTP Server 监听端口");
  }

  return {
    port: address.port,
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    getTraces: () => [...traces],
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
