# Neuro OJ VS Code 扩展发布 SOP

本文件定义 `Neuro-OJ/noj-vscode` 每次版本发布的标准操作流程、验收门禁与异常处理办法。目标版本以 SemVer 表示（例如 `0.1.1`），Git 标签统一加 `v` 前缀（例如 `v0.1.1`）。

## 角色与权限

| 角色       | 职责                                                                                      | 所需权限                                          |
| ---------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 发布负责人 | 确认范围、升级版本、补全文档、提 PR 并打标签                                              | `Neuro-OJ/noj-vscode` 写权限、GPG 提交签名        |
| 评审人     | 复核改动范围、版本号、`CHANGELOG.md` 与 CI 结果                                           | PR 评审与合入权限                                 |
| 商店管理员 | 维护 Marketplace Trusted Publishing 策略与 `marketplace` 环境保护规则，异常时兜底手动发布 | Marketplace `neuro-oj` 发布者权限、仓库管理员权限 |

## 发布前准备

### 1. 确认发布范围

1. 核对上一个标签到当前 `main` 的提交与 PR：
   ```bash
   git fetch --tags origin
   git log --oneline "$(git describe --tags --abbrev=0)..origin/main"
   ```
2. 确认所有计划纳入本版本的 PR 均已合入 `main`，且无未决阻断 Issue。
3. 按 SemVer 确定目标版本号：
   - 仅缺陷修复或文档/细节调整：递增修订号（如 `0.1.0` → `0.1.1`）。
   - 新增向后兼容功能或配置项：递增次版本号（如 `0.1.1` → `0.2.0`）。
   - 破坏性变更：递增主版本号（如 `0.2.0` → `1.0.0`）。

### 2. 更新版本与变更文档

从最新 `origin/main` 派生发布准备分支（禁止直接推送 `main`）：

```bash
git checkout -b release/v<version> origin/main
```

逐项检查并更新：

1. **版本号同步**：同步更新 `package.json` 的 `version` 与 `package-lock.json` 的根版本号（两者须一致，且与后续 Git 标签去掉 `v` 后一致）。
2. **更新 `CHANGELOG.md`**：在顶部新增 `## <version>` 小节，按用户可感知的效果列出本版本的新增、修复与变更，只记录本版本实际包含的改动。
3. **核对发布元数据与文档**：
   - `package.json`：`engines.vscode`、`publisher`（`neuro-oj`）、`license`（`AGPL-3.0-only`）、`contributes` 命令与配置项描述准确无误。
   - `LICENSE`：包含完整 AGPL-3.0-only 正文，无历史品牌残留。
   - `README.md`、`docs/settings.md`、`docs/development.md`：与当前命令、配置项和安装步骤一致。
   - `AGENTS.md`：不超过 120 行且不超过 2,500 字节（UTF-8）。

### 3. 本地校验与打包试装

使用 Node.js 22 在干净工作树中执行：

```bash
npm ci
npm run check
npm test
npm run test:host
npm run package -- -o neuro-oj-vscode-<version>.vsix
```

完成标准：

- `npm run check`（Prettier 格式检查 + `tsc --noEmit`）零错误。
- `npm test` 全部单元测试通过。
- `npm run test:host` 真实 VS Code 宿主测试通过（Linux 无桌面环境使用 `xvfb-run -a npm run test:host`）。
- `vsce package` 生成 `.vsix`，包内仅包含预期运行文件（无 `src/`、`out/test/`、`scripts/`、本地日志或临时文件）。

本地试装验收：

```bash
code --install-extension ./neuro-oj-vscode-<version>.vsix
```

在 VS Code 中抽测核心路径：

1. 活动栏打开 **Neuro OJ**，验证「配置服务器地址」「登录账号 / 使用访问令牌」「退出登录」。
2. 切换工作空间与选题，右键执行「预览题面」「初始化本地题目工作区」。
3. 抽测「本地 Mock 运行与调试」「云端自测」「提交代码或产物 ZIP」，确认报告 Webview、通知与「打开结果文件」正常。

> 验收完成后删除本地生成的 `.vsix` 文件，避免误提交。

### 4. 提交 PR 并确认 CI 全绿

1. 使用 GPG 签名提交并推送分支，向 `main` 发起 PR。
2. 等待 GitHub Actions `CI` 工作流全部通过（Format & typecheck、Unit tests、Extension Host tests、Package VSIX smoke check）。
3. 评审通过后合入 `main`，并确认合入后 `main` 分支的 `CI` 运行全绿。

## 正式发布

### 5. 一次性前置配置：Marketplace Trusted Publishing

本仓库通过 GitHub Actions OIDC（Trusted Publishing）自动发布至 Visual Studio Marketplace，**不在仓库中保存任何长期 PAT**。首次启用或策略变更时，需确保两端配置完全一致：

1. **GitHub Environment**：在仓库 Settings → Environments 维护名为 `marketplace` 的环境，并配置部署分支/标签策略仅允许 `v*` 标签触发。
2. **Visual Studio Marketplace 策略**：登录 [Visual Studio Marketplace 发布者后台](https://marketplace.visualstudio.com/manage/publishers/)，进入 `neuro-oj` → **Trusted Publishing**，创建 GitHub Actions 策略：
   - **Repository owner**：`Neuro-OJ`
   - **Repository**：`noj-vscode`
   - **Workflow**：`release.yml`（匹配文件名，非 YAML 内的 `name`）
   - **Environment**：`marketplace`

### 6. 发布 GitHub Release 与自动上架 Marketplace

1. 切换到已通过 CI 的最新 `main` 并创建带注释标签：
   ```bash
   git checkout main
   git pull --ff-only origin main
   git tag -a v<version> -m "Release v<version>"
   git push origin v<version>
   ```
2. 推送 `v*` 标签会自动触发 `.github/workflows/release.yml`：
   - **`release-vsix` 任务**：校验 SemVer 标签格式及 `tag == package.json version`，运行 `npm ci`、`npm run check`、`npm test`，打包 `neuro-oj-vscode-<version>.vsix` 与 `.sha256`，创建/更新 GitHub Release 并上传构建产物；
   - **`publish-marketplace` 任务**（仅正式版本，含 `-` 的预发布标签自动跳过）：在 `marketplace` 环境中下载同一份 `.vsix`，先执行 `sha256sum -c` 校验，再通过 `npx --no-install vsce publish --oidc --packagePath <asset> --skip-duplicate` 使用短期 OIDC 凭证发布至 Visual Studio Marketplace（扩展 ID：`neuro-oj.neuro-oj-vscode`）。
3. 按 `AGENTS.md` 中「GitHub Release 正文」规范编辑 Release 说明：依次包含**发布概述、主要变化、安装与使用**，注明支持的 VS Code 版本、VSIX 文件名、SHA-256 校验文件用途及任何兼容性说明。

> 如需在自动发布失败后通过手动上传兜底：从 GitHub Release 下载 `.vsix` 与 `.sha256`，执行 `sha256sum -c neuro-oj-vscode-<version>.vsix.sha256` 校验无误后，在 Marketplace `neuro-oj` 后台手动上传该 `.vsix`。

### 7. 线上验证

1. **GitHub Release**：确认资产包含 `.vsix` 与 `.vsix.sha256`，下载并校验 SHA-256 与实际安装可用。
2. **Visual Studio Marketplace**：确认 `publish-marketplace` 任务成功，待商店索引完成后，在 VS Code 扩展市场搜索 `neuro-oj.neuro-oj-vscode`，确认版本号、README、Changelog 与安装启动均正常。
3. 通知团队并关闭本版本关联的发布追踪 Issue。

## 异常处理与回滚

| 异常场景                                                     | 处理方式                                                                                                                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `release.yml` 报错 `Tag does not match package.json version` | 切勿复用错误标签强推已发布版本；若尚未对外公开，删除错误标签并在 `main` 补提版本号 PR 后重打标签。                                                                                |
| `release.yml` 网络抖动、Release 或 Marketplace 发布失败      | 在 GitHub Actions 中通过 `workflow_dispatch` 重新触发，**`Use workflow from` 选择目标标签 `v<version>`**（以满足 `marketplace` 环境标签规则）；脚本与 `--skip-duplicate` 均幂等。 |
| Marketplace OIDC 令牌换取失败（401/403）                     | 核对 Marketplace 后台 Trusted Publishing 策略中的 `Neuro-OJ` / `noj-vscode` / `release.yml` / `marketplace` 是否与仓库及工作流完全一致（区分大小写）。                            |
| 已发布版本发现严重缺陷                                       | 不覆盖或删除已有正式版本；尽快合入修复 PR，按修订号递增发布新版本（如 `v0.1.2`），并在旧版 Release 正文顶部标注已知问题与升级指引。                                               |
| 离线试装发现 `README` 链接或权限异常                         | 优先修补后发新修订版；若已上传 Marketplace，在后台或通过新标签流水线发布新版本号覆盖最新推荐版本。                                                                                |
