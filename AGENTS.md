# noj-vscode

本仓库维护 Neuro OJ 的 VS Code 扩展。

- 安装与快速上手见 [README.md](README.md)。
- 扩展配置项及默认值见 [设置文档](docs/settings.md)。
- 本地开发、测试与打包见 [开发文档](docs/development.md)。
- 版本发布流程与检查清单见 [发布 SOP](docs/release-sop.md)。

## AI 代理配置

- 为避免贡献者误提交本地配置，仓库默认忽略各 AI 代理的专用目录和配置。需要共享规则时，优先使用 `.agents/`。确需使用其他路径时再调整 `.gitignore`，仅放行要共享的文件。见 [开发文档](docs/development.md#ai-代理配置)。

## GitHub Release 正文

- 依次写发布概述、主要变化、安装与使用。用一两句话交代发布范围，变化按用户能感知的效果列出。
- 对照标签对应提交的 `CHANGELOG.md`、`README.md` 和 `package.json`，只写该版本的功能和改动，各项修复归入首次包含该修复的版本。标签版本须与 `package.json` 一致。
- 安装段写明支持的 VS Code 版本、VSIX 文件名和安装入口。有 SHA-256 校验文件时注明其用途。
- 涉及兼容性变化、迁移或已知限制时，写明影响和处理办法。验证结果与附件状态以实际检查为准。

## AGENTS.md 维护规则

- 仓库内每份 `AGENTS.md`（包括本文件）最多 120 行，空行计入行数。
- 每份文件最多 2.5 KB（2,500 字节），按 UTF-8 文件的实际字节数计算。
- 修改后检查两项上限。需要腾出空间时，将详细说明移至相关文档，并在 `AGENTS.md` 中保留链接。
