# DSH 社区插件

[English](README.md) | 中文

[![CI](https://github.com/Proton1917/dsh-harness-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/Proton1917/dsh-harness-plugin/actions/workflows/ci.yml)

本仓库由社区维护，提供四个 DeepSeek Harness Web 插件和一个终端界面。每个插件拥有独立的 `dsh.bundle` 配置层，可单独安装、移除和升级。DeepSeek 官方未参与维护或背书。

## 插件

| 包 | 功能 |
|---|---|
| `@proton1917/dsh-live-stats` | 实时显示输入、输出、总 token、缓存、耗时和流式吞吐率 |
| `@proton1917/dsh-web-background` | 提供与对话区域对齐的背景和语义玻璃主题 |
| `@proton1917/dsh-brand-mascot` | 提供可选的侧栏角色、品牌样式和 Agent 人设 |
| `@proton1917/dsh-medical` | 提供默认关闭的医学病例面板和不使用工具的医学模式 |
| [`@proton1917/dsh-tui`](packages/tui/README.md) | 全屏终端输入、DSH 模式切换、流式对话、工具结果、权限审批和会话恢复 |

每个包独立管理源码和运行状态。移除一个包时，只撤回它拥有的 Cordis 注册、界面、样式、Projection、命令和插槽。

## 安装正式发布包

本节的发布包适用于四个 Web 插件。[终端界面](packages/tui/README.md) 从源码目录安装到独立的 Profile。

`v0.1.0` 面向 registry 可安装的 DSH `0.1.1-rc.2`。可将一个或多个预构建 tarball 直接安装到 Web Profile：

```sh
dsh plugin --profile web add https://github.com/Proton1917/dsh-harness-plugin/releases/download/v0.1.0/proton1917-dsh-live-stats-0.1.0.tgz
dsh plugin --profile web add https://github.com/Proton1917/dsh-harness-plugin/releases/download/v0.1.0/proton1917-dsh-web-background-0.1.0.tgz
dsh plugin --profile web add https://github.com/Proton1917/dsh-harness-plugin/releases/download/v0.1.0/proton1917-dsh-brand-mascot-0.1.0.tgz
dsh plugin --profile web add https://github.com/Proton1917/dsh-harness-plugin/releases/download/v0.1.0/proton1917-dsh-medical-0.1.0.tgz
```

Profile 的 Bundle 成员变化后需要重启 `dsh web`。以下命令可以在不启动服务的情况下检查组合结果：

```sh
dsh --profile web --dump-config
```

### 启用医学 Agent Preset

医学包附带受管 Preset 安装命令。在 DSH 0.2.2-rc.3 上，脚本生成本地声明 Bundle 并装入 Web Profile。安装医学包后运行：

```sh
pnpm --dir "${DSH_HOME:-$HOME/.dsh}/profiles/web" exec dsh-medical-preset install
```

打开设置 → 通用，填写 DSH 模型选择器中存在的 Provider ID、Model ID 和推理强度，再启用医学病例分析。当前 `main` 源码默认使用严格锁定 Anthropic 的 OpenRouter 路由 `anthropic / anthropic/claude-fable-5.1 / high`；不可变的 `v0.1.0` 资产保留发布时的默认值。插件也接受其他已配置的 DSH 路由，Fable 不是运行前提。

移除医学包前，先删除受管 Preset：

```sh
pnpm --dir "${DSH_HOME:-$HOME/.dsh}/profiles/web" exec dsh-medical-preset remove
dsh plugin --profile web remove @proton1917/dsh-medical
```

安装程序只更新或删除带有自身管理标记的目录。遇到非本插件管理的同名 `medical` Preset 时，它会拒绝覆盖或删除。生成的私有 `@proton1917/dsh-medical-preset` Bundle 承载第五模式，不是额外发布的插件；卸载时先移除 Bundle，再删除受管文件。

## 从源码安装

克隆仓库后，安装所需的包目录：

```sh
git clone https://github.com/Proton1917/dsh-harness-plugin.git
cd dsh-harness-plugin
pnpm install
pnpm run build
dsh plugin --profile web add ./packages/live-stats
dsh plugin --profile web add ./packages/web-background
dsh plugin --profile web add ./packages/brand-mascot
dsh plugin --profile web add ./packages/medical
pnpm run medical:preset:install
```

请从各包目录安装插件。安装终端界面时运行 `dsh plugin --profile tui add ./packages/tui`，然后运行 `dsh tui`。设置 [zsh 快捷入口](packages/tui/README.md) 后，直接运行 `dsh` 即可进入终端界面。

## 医学数据和输出边界

医学分析安装后保持关闭。在当前 `main` 源码中，每个结构化病例都会创建新的医学模式 Session，写入确定性标题并使用标准 Session Log。完整医学提示、已配置路由和对话历史会在后续追问中保持稳定以复用缓存，同时继续向模型隐藏全部工具。

病例提交前必须去标识化。请勿填写姓名、身份证号、电话、住址、住院号或其他直接身份标识。使用者需要确认组织政策、患者授权、模型服务商数据条款和适用法律。

输出用于医学教学、研究和经临床人员复核的决策辅助。紧急风险需要线下临床评估。模型必须标注缺失信息，不得补写病例事实，也不得声称执行了未发生的实时指南或文献检索。

## 兼容性

`v0.1.0` 的四个 Web 发布包适配 DSH `0.1.1-rc.2`。当前源码适配 DSH `0.3.0-rc.2`，开发依赖固定使用 npm 的精确版本。

## 开发

```sh
pnpm install
pnpm run ci
pnpm run pack:check
pnpm audit
git diff --check
```

`pnpm run ci` 先检查类型、构建各包，再执行测试。终端测试在独立的 DSH 主目录内安装构建好的插件，并在 PTY 中编辑草稿。`pnpm run pack:check` 检查每个 tarball 的实际文件。Web 改动在 Harness Web 中确认，终端改动在交互式终端中确认。

依赖维护使用 `pnpm audit` 检查生产和开发依赖及全部严重等级。`pnpm-workspace.yaml` 中限定版本或父包的 override 为固定的 DSH 兼容依赖、HTTP 处理、URI 与 IP 解析、Zod、Hono、Vite、MCP Client 与 Server、图片解码和 LibreOffice 依赖选择安全补丁。MCP SDK 使用 `@hono/node-server 2.1.6` 修复路径处理和 WebSocket 升级安全问题。Hono 使用 `4.13.16` 修复 mount、路由、CSS、CSRF 和表单校验问题。qs override 选择 `6.16.1` 修复 `GHSA-6pq8-jhm2-2vcw`，覆盖 MCP SDK 的 Express 依赖。四个 Web 插件使用 Vitest `^4.1.12`，终端插件使用 `node:test`。Live Stats 精确固定 Zod `4.6.6`，与 DSH 共用 schema 类型。工作区显式安装 MCP SDK `1.32.0`，满足 Google GenAI 的可选 peer 依赖。这些 override 适用于本工作区。官方 Desktop Host 通过应用内置更新机制获取依赖更新。

## 品牌与许可证

源码采用 BSD-3-Clause。Tokenizer 来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，图片许可和限制见 [ASSET_NOTICE.md](ASSET_NOTICE.md) 及各包通知文件。

“DeepSeek Harness”仅用于说明与上游项目的兼容关系。项目名称和官方品牌素材仍受上游[品牌使用规范](https://github.com/deepseek-ai/deepseek-harness/blob/master/BRAND_GUIDELINES.zh.md)约束。本仓库不表示官方赞助、合作或授权。
