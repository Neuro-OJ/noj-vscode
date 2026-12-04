# Neuro OJ for VS Code

在 VS Code 中练习 Neuro OJ 题目、运行自测并提交评测。

## 安装

需要 VS Code 1.74 或更高版本。

1. 下载 `.vsix` 安装包。 [GitHub Releases](https://github.com/Neuro-OJ/noj-vscode/releases)
2. 在命令面板运行「扩展：从 VSIX 安装」，选择下载的文件。

在 WSL 或远程窗口做题时，请在该窗口中安装扩展。

## 开始做题

1. 从活动栏打开 **Neuro OJ**，用账号密码或访问令牌登录。默认连接 Neuro OJ 官网。使用自部署实例时，可在登录前配置服务器。 [扩展设置](docs/settings.md#服务器连接)
2. 切换到目标工作空间并选题。右键可预览题面或初始化本地工作区。初始化会写入题目版本配置，并在入口文件为空时填入可用模板。
3. 在命令面板运行「Neuro OJ: 云端自测 (Self-Test)」或「Neuro OJ: 提交代码或产物 ZIP」。提交 ZIP 前，可在 Neuro OJ 输出面板核对文件清单。
4. 评测结束后查看报告，或从通知中点「打开结果文件」查看 JSON。

需要本地调试时，请在信任的工作区运行「Neuro OJ: 本地 Mock 运行与调试」。

## 扩展设置

在 VS Code 设置中搜索 `neuroOj`，可调整服务器、请求超时、结果保留数量及本地调试工具。 [常用设置](docs/settings.md)

## 开发

[开发、测试与打包](docs/development.md)

项目采用 AGPL-3.0-only 许可证。 [LICENSE](LICENSE)
