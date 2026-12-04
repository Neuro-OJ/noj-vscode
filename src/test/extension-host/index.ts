import assert from "node:assert/strict";
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import * as vscode from "vscode";
import { ProblemItem } from "../../main/problems/tree";
import type { Problem, SelectedProblem } from "../../main/types";
import { readWorkspaceProblemConfig } from "../../main/workspace/config";

/** 真正的 Extension Host 入口；仅自动输入选择与本地 HTTP 服务使用测试替身。 */
export async function run(): Promise<void> {
  const cases: string[] = [],
    requests: string[] = [];
  const output: Array<{ level: string; line: string }> = [];
  const notices: string[] = [],
    errors: string[] = [];
  let chosenDomain = "school-a",
    version = "v1",
    revoked = false,
    resultVisibility: "hidden" | "cases" = "hidden";
  const submitted: Array<{ domain: string; body: Record<string, unknown> }> =
    [];
  const domains = ["school-a", "school-b"].map((slug) => ({
    id: slug,
    slug,
    name: slug,
    status: "active",
  }));
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://127.0.0.1");
    requests.push(`${request.method} ${url.pathname}${url.search}`);
    const send = (value: unknown, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (url.pathname === "/api/v1/instance") return send({ data: {} });
    if (url.pathname === "/api/v1/auth/me") {
      return request.headers.authorization === "Bearer host-fixture-token"
        ? send({ data: { id: "host-student", username: "host-student" } })
        : send({ error: "测试令牌无效" }, 401);
    }
    if (url.pathname === "/api/v1/me/domains") return send({ data: domains });
    if (url.pathname === "/api/v1/auth/logout") return send({ data: {} });
    const match = url.pathname.match(
      /^\/api\/v1\/domains\/(school-[ab])\/(.*)$/,
    );
    if (!match) return send({ error: "未声明的测试接口" }, 404);
    const domain = match[1],
      resource = match[2];
    if (resource === "problems")
      return send({
        items: [
          {
            reference: { display_ref: "main:1001" },
            title: "共享代码题",
            kind: "ai",
          },
        ],
        total: 1,
      });
    if (resource === "submissions" && request.method === "POST") {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw) as Record<string, unknown>;
      if (body.version_id !== version)
        return send(
          {
            error: {
              code: "PROBLEM_ANSWER_VERSION_CHANGED",
              message: "作答版本已变化",
            },
          },
          409,
        );
      submitted.push({ domain, body });
      return send(
        { data: { id: "host-submission", public_id: "42", status: "pending" } },
        201,
      );
    }
    if (resource === "submissions/host-submission")
      return send({
        data: {
          id: "host-submission",
          problem_id: "source-problem",
          file_name: "submission.py",
          status: resultVisibility === "cases" ? "finished" : undefined,
          result_visibility: resultVisibility,
          result: {
            score: 9876,
            time_ms: 999,
            memory_kb: 888,
            output: "FORBIDDEN_EVALUATOR_TEXT",
          },
        },
      });
    if (revoked && resource.startsWith("problems/main:1001"))
      return send({ error: { message: "资源不可访问" } }, 404);
    if (resource === "problems/main:1001/template")
      return send({
        data: {
          version_id: version,
          template_content: `# ${domain} ${version}\nprint(1)\n`,
        },
      });
    if (resource === "problems/main:1001/versions")
      return send({
        items: [
          {
            version_id: version,
            version: version === "v1" ? 1 : 2,
            change_note: "发布",
            published_at: new Date().toISOString(),
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
        answer_version_id: version,
      });
    if (resource === "problems/main:1001")
      return send({
        version_id: version,
        version: version === "v1" ? 1 : 2,
        supported_languages: ["python3"],
        content: { title: "共享代码题", submission_mode: "code" },
      });
    send({ error: "未声明的测试资源" }, 404);
  });
  server.on("clientError", (_error, socket) => {
    socket.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  const localAddress = "127.0.0.1:" + address.port;
  let input: string | undefined;
  let chooseServer: (
    items: readonly vscode.QuickPickItem[],
  ) => vscode.QuickPickItem | undefined = () => undefined;
  let serverItems: readonly vscode.QuickPickItem[] = [];
  let serverInputOpens = 0;
  let serverValidation: unknown;
  const config = vscode.workspace.getConfiguration("neuroOj");
  assert.equal(
    config.inspect<string>("serverUrl")?.defaultValue,
    "https://neuro-oj.icu",
  );
  await config.update(
    "serverUrl",
    "https://" + localAddress,
    vscode.ConfigurationTarget.Global,
  );
  await config.update(
    "pollIntervalSeconds",
    1,
    vscode.ConfigurationTarget.Global,
  );
  const originals = {
    input: vscode.window.showInputBox,
    pick: vscode.window.showQuickPick,
    information: vscode.window.showInformationMessage,
    warning: vscode.window.showWarningMessage,
    error: vscode.window.showErrorMessage,
    channel: vscode.window.createOutputChannel,
    statusBar: vscode.window.createStatusBarItem,
  };
  const statusBars: vscode.StatusBarItem[] = [];
  try {
    // 只替代交互回答，真实命令、编辑器事件、进度、存储和输出通道仍由宿主执行。
    vscode.window.showInputBox = async (options) => {
      if (options?.title === "添加新服务器") {
        serverInputOpens++;
        assert.equal(options.value, undefined);
        assert(options.validateInput);
        assert.deepEqual(await options.validateInput("neuro-oj.icu"), {
          message:
            "将使用：https://neuro-oj.icu。按 Enter 确认后检查服务器连接。",
          severity: vscode.InputBoxValidationSeverity.Info,
        });
        serverValidation =
          input === undefined ? undefined : await options.validateInput(input);
        if (
          typeof serverValidation === "object" &&
          serverValidation !== null &&
          "severity" in serverValidation &&
          serverValidation.severity === vscode.InputBoxValidationSeverity.Error
        ) {
          return undefined;
        }
      }
      return input;
    };
    Object.assign(vscode.window, {
      showQuickPick: async (
        items: readonly vscode.QuickPickItem[],
        options?: vscode.QuickPickOptions,
      ) => {
        if (options?.title === "配置 Neuro OJ 服务器") {
          assert.equal(options.placeHolder, "搜索服务器…");
          assert.equal(options.matchOnDescription, true);
          assert.equal(items[0].alwaysShow, true);
          serverItems = items;
          return chooseServer(items);
        }
        return items.find(
          (item) =>
            item.description === chosenDomain ||
            item.label === "使用当前工作区目录",
        );
      },
    });
    vscode.window.showInformationMessage = (async (
      message: string,
      ...items: unknown[]
    ) => {
      notices.push(message);
      return items.includes("提交评测") ? "提交评测" : undefined;
    }) as typeof vscode.window.showInformationMessage;
    vscode.window.showWarningMessage = (async (
      message: string,
      ...items: unknown[]
    ) => {
      notices.push(message);
      return items.includes("改用 HTTP") ? "改用 HTTP" : undefined;
    }) as typeof vscode.window.showWarningMessage;
    vscode.window.showErrorMessage = (async (message: string) => {
      errors.push(message);
    }) as typeof vscode.window.showErrorMessage;
    vscode.window.createOutputChannel = ((
      ...args: Parameters<typeof vscode.window.createOutputChannel>
    ) => {
      assert.deepEqual(args[1], { log: true });
      const channel = originals.channel(...args);
      return new Proxy({} as typeof channel, {
        get(_target, key) {
          if (key === "info" || key === "warn" || key === "error")
            return (line: string) => {
              output.push({ level: key, line });
              channel[key](line);
            };
          const value = Reflect.get(channel, key);
          return typeof value === "function" ? value.bind(channel) : value;
        },
      });
    }) as typeof vscode.window.createOutputChannel;
    vscode.window.createStatusBarItem = ((
      ...args: Parameters<typeof vscode.window.createStatusBarItem>
    ) => {
      const item = originals.statusBar(...args);
      statusBars.push(item);
      return item;
    }) as typeof vscode.window.createStatusBarItem;
    const extension = vscode.extensions.getExtension(
      "neuro-oj.neuro-oj-vscode",
    );
    assert(extension, "宿主必须加载当前开发扩展");
    await extension.activate();
    assert.equal(extension.isActive, true);
    const commands = await vscode.commands.getCommands(true);
    for (const command of [
      "configureServer",
      "useToken",
      "selectDomain",
      "selectProblem",
      "openTemplate",
      "showVersions",
      "initWorkspace",
      "previewStatement",
      "runLocalMock",
      "selfTest",
      "submit",
      "logout",
    ])
      assert(commands.includes(`neuroOj.${command}`));
    cases.push("实际激活扩展并检查宿主注册命令");
    const statusBar = statusBars[0];
    assert.equal(statusBar.command, "neuroOj.login");
    const configureServer = () =>
      vscode.commands.executeCommand("neuroOj.configureServer");
    await configureServer();
    assert.deepEqual(
      serverItems.map(({ label }) => label),
      ["$(add) 添加新服务器", "内置预设", "127.0.0.1:3000", "neuro-oj.icu"],
    );
    assert.equal(serverItems[1].kind, vscode.QuickPickItemKind.Separator);
    assert.equal(serverInputOpens, 0);
    chooseServer = (items) => items[0];
    await configureServer();
    input = "ftp://neuro-oj.icu";
    await configureServer();
    assert.deepEqual(serverValidation, {
      message: "Neuro OJ 网站地址只支持 HTTP 或 HTTPS",
      severity: vscode.InputBoxValidationSeverity.Error,
    });
    assert.equal(serverItems.length, 4);
    assert.equal(requests.length, 0);
    assert.equal(
      vscode.workspace.getConfiguration("neuroOj").get("serverUrl"),
      "https://" + localAddress,
    );
    assert.equal(errors.length, 0);
    cases.push("服务器列表包含固定添加入口和预设，取消与格式错误均保留配置");

    input = "https\\://" + localAddress;
    await configureServer();
    assert.equal(errors.length, 0, errors.join("\n"));
    assert(
      requests.includes("GET /api/v1/instance"),
      JSON.stringify({ notices, output }),
    );
    assert.equal(
      vscode.workspace.getConfiguration("neuroOj").get("serverUrl"),
      "http://" + localAddress,
    );
    const warnings = output
      .filter(({ level }) => level === "warn")
      .map(({ line }) => line);
    assert(warnings.includes("[Auth] 暂时无法连接 https://" + localAddress));
    assert(
      warnings.some(
        (line) =>
          line.startsWith("[Auth] ") &&
          /wrong[ _]version[ _]number/i.test(line),
      ),
    );
    cases.push("默认生产地址与本机切换 HTTP，日志分别保留网址和错误详情");
    input = "host-fixture-token";
    await vscode.commands.executeCommand("neuroOj.useToken");
    assert(notices.some((line) => line.includes("访问令牌有效")));
    assert.equal(statusBar.command, undefined);
    cases.push("真实 SecretStorage 登录及域题库加载");
    input = "rejected-token";
    await vscode.commands.executeCommand("neuroOj.useToken");
    assert(errors.some((line) => line.includes("测试令牌无效")));
    const beforeRefresh = requests.length;
    await vscode.commands.executeCommand("neuroOj.refreshProblems");
    assert(
      requests.slice(beforeRefresh).includes("GET /api/v1/me/domains"),
      "无效令牌不得中断原会话",
    );
    assert.equal(statusBar.command, undefined);
    cases.push("无效令牌不影响原会话和题库刷新");
    const problem: Problem = {
      id: "fixture-source-problem",
      display_id: "main:1001",
      title: "共享代码题",
      difficulty: "",
      is_objective: false,
      submission_mode: "code",
    };
    const choose = () =>
      vscode.commands.executeCommand<SelectedProblem>(
        "neuroOj.selectProblem",
        problem,
      );
    const openDraft = async (expectedTemplate: string) => {
      const errorCount = errors.length;
      await vscode.commands.executeCommand("neuroOj.openTemplate");
      assert.equal(errors.length, errorCount, errors[errorCount]);
      const editor = vscode.window.activeTextEditor;
      assert(editor, `应打开模板 ${expectedTemplate}`);
      assert(
        editor.document.getText().includes(expectedTemplate),
        `应显示模板 ${expectedTemplate}`,
      );
      return editor;
    };
    const problemItem = ProblemItem.problem(problem, false);
    const a = await vscode.commands.executeCommand<SelectedProblem>(
      "neuroOj.selectProblem",
      problemItem,
    );
    assert.equal(a.domainSlug, "school-a");
    assert.equal(a.displayId, "main:1001");
    assert.match(statusBar.text, /main:1001/);
    assert.equal(statusBar.command, undefined);
    cases.push("题目树的内联选题命令使用公开题号读取版本");
    const folder = vscode.workspace.workspaceFolders![0].uri;
    const file = vscode.Uri.joinPath(folder, "submission.py");
    const source = "print('host code')\n";
    await vscode.workspace.fs.writeFile(file, Buffer.from(source));
    const firstInitRequest = requests.length;
    await vscode.commands.executeCommand("neuroOj.initWorkspace", problemItem);
    const binding = await readWorkspaceProblemConfig(folder.fsPath);
    assert(binding);
    assert.equal(binding.domainSlug, "school-a");
    assert.equal(binding.reference, "main:1001");
    assert.equal(binding.versionId, "v1");
    assert(
      requests
        .slice(firstInitRequest)
        .includes(
          "GET /api/v1/domains/school-a/problems/main:1001/template?version_id=v1",
        ),
    );
    assert(
      !requests.some((request) => request.includes("/problems/undefined")),
    );
    assert.equal(
      Buffer.from(await vscode.workspace.fs.readFile(file)).toString(),
      source,
    );
    cases.push("题目树初始化工作区，读取正确版本并保留已有代码");
    const draft = await openDraft("# school-a v1");
    assert.equal(draft.document.languageId, "python");
    const draftChanged = new Promise<void>((resolve) => {
      const listener = vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document !== draft.document || !event.contentChanges.length)
          return;
        listener.dispose();
        resolve();
      });
    });
    assert(
      await draft.edit((edit) =>
        edit.insert(new vscode.Position(0, 0), "# STUDENT_DRAFT_A\n"),
      ),
      "宿主应接受草稿编辑",
    );
    await draftChanged;
    chosenDomain = "school-b";
    await vscode.commands.executeCommand("neuroOj.selectDomain");
    assert.equal((await choose()).domainSlug, "school-b");
    const otherDraft = await openDraft("# school-b v1");
    assert(
      !otherDraft.document.getText().includes("STUDENT_DRAFT_A"),
      "另一个域的模板应独立于已编辑的草稿",
    );
    chosenDomain = "school-a";
    await vscode.commands.executeCommand("neuroOj.selectDomain");
    await choose();
    const restoredDraft = await openDraft("# school-a v1");
    assert(
      restoredDraft.document.getText().includes("STUDENT_DRAFT_A"),
      "切回原域应恢复已编辑的草稿",
    );
    cases.push("真实编辑器事件保存草稿，两个域的同源题互不覆盖");
    version = "v2";
    await choose();
    const updatedDraft = await openDraft("# school-a v2");
    assert(
      !updatedDraft.document.getText().includes("STUDENT_DRAFT_A"),
      "新版本的模板应独立于旧版本的草稿",
    );
    await vscode.commands.executeCommand("neuroOj.showVersions");
    cases.push("新版本草稿独立，并通过已注册命令读取版本沿革");
    const code = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(code);
    await vscode.commands.executeCommand("neuroOj.submit");
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].domain, "school-a");
    assert.equal(submitted[0].body.problem_ref, "main:1001");
    assert.equal(submitted[0].body.version_id, "v2");
    assert.equal(submitted[0].body.code, code.getText());
    assert(
      output.some(
        ({ line }) =>
          line.startsWith("[Submit] ") &&
          line.includes("结果按比赛规则暂未公开"),
      ),
    );
    assert(
      !output.some(({ line }) =>
        /98\.76|999 ms|888 KiB|FORBIDDEN_EVALUATOR_TEXT/.test(line),
      ),
    );
    assert(!notices.some((line) => line.includes("98.76")));
    const resultFile = () => {
      const entry = output
        .filter(({ line }) => line.includes(" · 结果文件 "))
        .pop();
      assert(entry, "应记录结果文件路径");
      return vscode.Uri.file(entry.line.split(" · 结果文件 ")[1]);
    };
    const hiddenFile = resultFile();
    const hiddenReport = Buffer.from(
      await vscode.workspace.fs.readFile(hiddenFile),
    ).toString("utf8");
    const hidden = JSON.parse(hiddenReport);
    assert.equal(hidden.submissionId, "42");
    assert.equal(hidden.feedback.hidden, true);
    assert.equal(hidden.feedback.score, null);
    assert.equal(hidden.feedback.timeMs, undefined);
    assert.equal(hidden.feedback.memoryKb, undefined);
    assert(!hiddenReport.includes("FORBIDDEN_EVALUATOR_TEXT"));
    cases.push("真实提交携带使用域与版本，隐藏结果文件只保存回执");

    await vscode.workspace
      .getConfiguration("neuroOj")
      .update(
        "submissionReportRetention",
        1,
        vscode.ConfigurationTarget.Global,
      );
    resultVisibility = "cases";
    await vscode.commands.executeCommand("neuroOj.submit");
    assert.equal(submitted.length, 2);
    const visibleReport = JSON.parse(
      Buffer.from(await vscode.workspace.fs.readFile(resultFile())).toString(
        "utf8",
      ),
    );
    assert.equal(visibleReport.feedback.output, "FORBIDDEN_EVALUATOR_TEXT");
    assert(
      !output.some(({ line }) => line.includes("FORBIDDEN_EVALUATOR_TEXT")),
    );
    await assert.rejects(async () => vscode.workspace.fs.stat(hiddenFile), {
      code: "FileNotFound",
    });
    cases.push("可见评测输出只进入结果文件，并按保留数量清理旧报告");
    await vscode.window.showTextDocument(code);

    version = "v3";
    await vscode.commands.executeCommand("neuroOj.submit");
    assert.equal(submitted.length, 2);
    assert.equal(code.getText(), source);
    assert(notices.some((line) => line.includes("当前文件保留")));
    cases.push("版本冲突保留实际文件，拒绝静默更新版本提交");
    revoked = true;
    assert.equal(await choose(), undefined);
    assert.equal(code.getText(), source);
    assert(errors.some((line) => line.includes("资源不可访问")));
    assert(
      output.some(
        ({ level, line }) =>
          level === "error" &&
          line.startsWith("[Problems] ") &&
          line.includes("资源不可访问"),
      ),
    );
    assert(!notices.some((line) => line.includes("尚未发布任何版本")));
    assert(!requests.some((item) => item.includes("/api/v1/problems")));
    cases.push("共享撤销后真实题目选择拒绝，保持本地代码且不回退旧入口");
    const serverAddress = "http://" + localAddress;
    input = serverAddress + "/other-instance";
    await configureServer();
    assert.equal(statusBar.command, "neuroOj.login");
    assert.match(statusBar.text, /登录 Neuro OJ/);
    chooseServer = (items) =>
      items.find((item) => item.label === serverAddress);
    const beforeHistoryPick = serverInputOpens;
    await configureServer();
    assert.equal(serverItems[2].label, serverAddress + "/other-instance");
    assert.equal(serverInputOpens, beforeHistoryPick);
    assert.equal(statusBar.command, undefined);
    assert.match(statusBar.text, /school-a · main:1001/);
    cases.push("切换服务器不沿用他处的用户资料，切回恢复原选题");

    chooseServer = () => undefined;
    await configureServer();
    assert.equal(serverItems[2].label, serverAddress);
    assert.equal(serverItems[3].label, serverAddress + "/other-instance");
    assert.equal(
      serverItems.filter((item) => item.label === serverAddress).length,
      1,
    );
    cases.push("从历史直接切换服务器并更新使用顺序，同一地址只显示一次");
    await vscode.commands.executeCommand("neuroOj.logout");
    assert(notices.includes("已退出 Neuro OJ"));
    assert.equal(statusBar.command, "neuroOj.login");
    await vscode.commands.executeCommand("neuroOj.submit");
    assert(notices.includes("请先登录 Neuro OJ"));
    assert.equal(submitted.length, 2);
    cases.push("已注册退出命令清除真实宿主会话");
    writeReport("passed");
  } catch (error) {
    writeReport(
      "failed",
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    );
    throw error;
  } finally {
    vscode.window.showInputBox = originals.input;
    vscode.window.showQuickPick = originals.pick;
    vscode.window.showInformationMessage = originals.information;
    vscode.window.showWarningMessage = originals.warning;
    vscode.window.showErrorMessage = originals.error;
    vscode.window.createOutputChannel = originals.channel;
    vscode.window.createStatusBarItem = originals.statusBar;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  function writeReport(status: string, failure?: string) {
    const target = process.env.NOJ_EXTENSION_HOST_REPORT;
    assert(target, "使用 npm run test:host 提供独立报告目录");
    writeFileSync(
      target,
      JSON.stringify(
        {
          status,
          vscode_version: vscode.version,
          boundary:
            "真实 Extension Host + 自动交互回答 + 本地模拟 HTTP；不代表真实 core/Judge 全链路",
          cases,
          requests,
          ...(failure ? { failure } : {}),
        },
        null,
        2,
      ),
    );
  }
}
