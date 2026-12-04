# 本地开发与测试

使用 Node.js 22，在仓库根目录运行以下命令安装依赖、检查格式与类型并执行单元测试。

```bash
npm ci
npm run check
npm test
```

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

在 VS Code 命令面板运行「扩展：从 VSIX 安装」，选择生成的 `.vsix` 文件进行试装。

## 发布流程

正式发版与上架流程见 [发布 SOP](release-sop.md)。
