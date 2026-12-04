# Neuro OJ for VS Code

在 VS Code 里选题、编写 Python 解答、运行自测和提交评测。扩展支持 Neuro OJ 官网和自部署实例，交付为 `.vsix` 安装包。

## 安装

1. 下载 `.vsix` 安装包。[GitHub Releases](https://github.com/Neuro-OJ/noj-vscode/releases)
2. 在 VS Code 命令面板运行「扩展：从 VSIX 安装」，选中安装包。
3. 如果在 WSL 或其他远程窗口开发，把扩展安装到该窗口使用的远程扩展宿主。

扩展要求 VS Code 1.74 或更新版本。

## 从选题到提交

1. 打开活动栏的 **Neuro OJ**。默认连接 Neuro OJ 官网。使用其他实例时，运行「Neuro OJ: 配置服务器地址」，输入域名或完整网址。裸域名默认使用 HTTPS，`localhost:3000` 等本机回环地址默认使用 HTTP。[Neuro OJ 官网](https://neuro-oj.icu)
2. 用账号密码或访问令牌登录。扩展支持两步验证，凭据按服务器隔离并保存在 VS Code 的 SecretStorage 中。
3. 切换到目标工作空间，从题目列表选择题目。右键可预览题面或初始化本地题目工作区。初始化会创建 `.noj/problem.json`、`.nojignore`，并在有模板且目标文件为空时写入模板。
4. 在命令面板运行「Neuro OJ: 云端自测 (Self-Test)」或「Neuro OJ: 提交代码或产物 ZIP」。提交会使用已选题目的作答版本。若提示版本已变化，刷新并重新选题后，再确认新版本并提交。

## 调试和评测结果

| 用途     | 操作                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 本地调试 | 在信任的工作区运行「Neuro OJ: 本地 Mock 运行与调试」。可用本机 `noj-judge run-local`，也可用 Python 运行 `.noj/local_eval.py` 或当前脚本，查看 Mock LLM 调用记录。 |
| 云端自测 | 对支持的代码题运行自测。OI 题可选择默认样例或输入自定义样例。                                                                                                      |
| 正式提交 | 根据题型提交 Python 代码、ZIP 产物或单个预测数据文件。ZIP 打包遵循 `.nojignore`，并排除 `.env` 和 `.env.*`。确认前可在 Neuro OJ 输出面板核对文件清单。             |
| 查看结果 | VS Code 显示完成提示和可视化评测报告。点击「打开结果文件」查看保存在扩展全局存储目录里的 JSON。比赛期间隐藏的结果只保存回执。                                      |

## 常用设置

在 VS Code 设置里搜索 `neuroOj`。

| 设置                                | 用途                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `neuroOj.serverUrl`                 | 连接的 Neuro OJ 实例，默认 `https://neuro-oj.icu`。                      |
| `neuroOj.submissionReportRetention` | 本地提交结果保留数量，默认 20 份。保存新结果时会清理超出上限的最旧文件。 |
| `neuroOj.pythonBinary`              | 本地 Mock 使用的 Python 可执行文件。                                     |
| `neuroOj.localJudgeBinary`          | 本地评测使用的 `noj-judge` 可执行文件。                                  |

## 本地开发

使用 Node.js 22。安装依赖、检查代码、运行单元测试并生成 VSIX。

```bash
npm ci
npm run check
npm test
npm run package
```

用以下命令运行真实 VS Code 扩展宿主测试。

```bash
npm run test:host
```

宿主测试使用独立配置、临时工作区和本机模拟服务。可用 `NOJ_VSCODE_BINARY` 指定 VS Code 可执行文件。Linux 无桌面环境下可通过 `xvfb-run` 启动测试。

- `src/main` 存放扩展代码，按 API、认证、题库、工作区、评测和本地 Mock 划分。
- `src/test` 存放单元与流程测试，`src/test/extension-host` 是扩展宿主测试入口。

项目采用 AGPL-3.0-only 许可证。[LICENSE](LICENSE)
