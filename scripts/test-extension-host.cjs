// 使用已安装的 VS Code，在独立 profile 与工作目录运行真实 Extension Host。
const { spawn } = require("node:child_process");
const {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const extension = path.resolve(__dirname, "..");
const root = mkdtempSync(path.join(tmpdir(), "noj-extension-host-"));
const workspace = path.join(root, "workspace");
mkdirSync(workspace);
const report = path.join(root, "report.json");
const log = path.join(root, "host.log");
const args = [
  // The Linux CI runner starts VS Code from an unpacked tarball.
  ...(process.platform === "linux" && process.env.GITHUB_ACTIONS === "true"
    ? ["--no-sandbox"]
    : []),
  "--wait",
  "--new-window",
  "--disable-extensions",
  "--disable-workspace-trust",
  "--skip-welcome",
  "--skip-release-notes",
  "--disable-gpu",
  "--password-store=basic",
  `--user-data-dir=${path.join(root, "profile")}`,
  `--extensions-dir=${path.join(root, "extensions")}`,
  `--extensionDevelopmentPath=${extension}`,
  `--extensionTestsPath=${path.join(extension, "out/test/extension-host")}`,
  workspace,
];
console.log(`独立 Extension Host 验收目录：${root}`);
const child = spawn(resolveVsCodeBinary(), args, {
  env: { ...process.env, NOJ_EXTENSION_HOST_REPORT: report },
  stdio: ["ignore", "pipe", "pipe"],
});
function resolveVsCodeBinary() {
  if (process.env.NOJ_VSCODE_BINARY) return process.env.NOJ_VSCODE_BINARY;
  if (process.platform !== "win32") return "code";

  for (const directory of (process.env.PATH || "").split(path.delimiter)) {
    if (!directory || !existsSync(path.join(directory, "code.cmd"))) continue;
    const executable = path.resolve(directory, "..", "Code.exe");
    if (existsSync(executable)) return executable;
  }
  return "Code.exe";
}

let output = "";
child.stdout.on("data", (chunk) => {
  output += chunk;
});
child.stderr.on("data", (chunk) => {
  output += chunk;
});
const timer = setTimeout(() => {
  console.error("独立 Extension Host 超过 120 秒，验收失败。");
  child.kill("SIGTERM");
}, 120000);
child.on("error", (error) => {
  clearTimeout(timer);
  writeFileSync(log, output + error.message);
  console.error(
    `${error.message}\n可用 NOJ_VSCODE_BINARY 指定 VS Code 可执行文件。`,
  );
  process.exitCode = 1;
});
child.on("close", (code, signal) => {
  clearTimeout(timer);
  writeFileSync(log, output);
  console.log(`宿主日志：${log}`);
  try {
    const result = JSON.parse(readFileSync(report, "utf8"));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = code === 0 && result.status === "passed" ? 0 : 1;
  } catch {
    console.error(`VS Code 退出状态：${signal ?? code}`);
    if (output.trim()) console.error(output.trimEnd());
    console.error("宿主没有生成验收报告。请检查 host.log 和 profile/logs。");
    process.exitCode = 1;
  }
});
