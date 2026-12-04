# 本地开发与测试

使用 Node.js 22，在仓库根目录运行以下命令安装依赖、检查格式与类型并执行单元测试。

```bash
npm ci
npm run check
npm test
```

## AI 代理配置

为避免贡献者误提交个人配置或凭据，仓库默认忽略各 AI 代理的专用目录和配置。团队共用的技能或规则优先放在 `.agents/`，该目录可以随仓库提交。确需使用其他路径时，再调整 `.gitignore`，仅放行要共享的文件。凭据、会话记录和个人配置应留在本机。

## VS Code 宿主测试

安装 VS Code 后，运行下列命令。测试会创建临时配置和工作区，并连接本地模拟服务。

```bash
npm run test:host
```

可用 `NOJ_VSCODE_BINARY` 指定 VS Code 可执行文件。Linux 无桌面环境时，用 `xvfb-run` 启动测试。

```bash
NOJ_VSCODE_BINARY=/path/to/code xvfb-run -a npm run test:host
```

## 打包 VSIX

```bash
npm run package
```

`.vscodeignore` 仅允许扩展运行文件、清单和随包文档进入 VSIX。新增需要随扩展交付的资源时，同步更新该文件，并用 `npx vsce ls` 核对打包清单。

在 VS Code 命令面板运行「扩展：从 VSIX 安装」，选择生成的 `.vsix` 文件进行试装。

## 发布流程

正式发版与上架流程见 [发布 SOP](release-sop.md)。
