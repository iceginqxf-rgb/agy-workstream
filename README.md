# agy-workstream

Antigravity 插件：**主会话作为 Orchestrator（指挥者）+ 右侧边栏作为 Workstream 控制台**，默认使用本地原生任务，也可绑定 **GitHub Projects v2 增量自动同步**（无需 Rail），并支持调度本机多种 **Coding Agent CLI**（Codex、Droid、Pi、Claude Code 及原生 Antigravity 子代理）形成完整闭环。

## 核心特性

1. **Orchestrator 只指挥不下场**
   - 借助 Antigravity `PreToolUse` Hook 与 `/workstream` Skill，主会话专注于拆解目标、创建任务、编写 `plan.md`、派发 Worker、审核结构化 Handoff、向人提出决策问题。
2. **右侧边栏 MCP App（5 个面板）**
   - **Tasks**：五态分组 + `Waiting` 派生态，支持 Fishbone 父子层级、GitHub Issue / PR 联动与一键打开 `plan.md`。
   - **Agents**：实时查看后台 Worker 状态、所用 CLI / 模型 / 思考强度、耗时、最新日志活动、Handoff 校验结果及 Interrupt 操作。
   - **Inbox**：非阻塞排队式 `AskUser` 决策卡片 + `RequestAttention` 文档待审列表；作答后自动回传消息唤醒主会话。
   - **Threads & Ledger**：多主题线程流（`` `TASK-N` `` 渲染为可点击标签）、进度账本与共享文件夹浏览器。
   - **Settings（Workers & GitHub）**：直接选择 **Coding Agent CLI / 模型 / 思考强度** 以及 **任务源（原生本地任务 / GitHub Projects v2 绑定与解绑）**。所有工作目录、Git Worktree、共享文件夹与 Schema 路径由后端全自动托管，不打扰用户决策。
3. **任务源严格隔离与 GitHub Projects v2 增量自动同步**
   - 新项目默认 `taskSource = native`：任务只存本地，零 GitHub Issue / Project 同步；PR 关联与合并照常可用。
   - 绑定看板后切换为 `github_project`。任务与 Worker 列表、派发 / 续跑 / 审查只作用于当前任务源；另一侧数据原样保留（解绑后再绑定即恢复），原生任务永远不会被推送为 Issue。
   - 有任何 `running` / `pending` Worker 时禁止绑定或解绑（服务端拒绝，界面按钮禁用）。
   - 旧项目没有 `taskSource` 字段时：已启用 `githubProject` 的按 `github_project` 处理，任务与 Worker 归属不变。
   - 本地 `.workstream/` 提供毫秒级文件状态机；任务源为 `github_project` 时通过本机 `gh` CLI 与 GitHub Issues + Projects v2 双向增量同步：
     - 状态映射：`todo ↔ Todo`、`in_progress ↔ In Progress`、`in_review ↔ In Review`、`done ↔ Done`、`canceled ↔ Canceled`
     - 原生 Fishbone 子 Issue 关联（`addSubIssue` GraphQL mutation）
     - 增量单飞（single-flight）推送：仅同步新增/漂移任务，跳过未变化的历史任务
     - `open_workstream` 命中已绑定项目时自动触发后台同步（默认 60s 节流）
     - 瞬态网络错误指数退避重试（最多 2 次），并将 `lastError` / `lastErrorCode` / `lastErrorDetail` 持久化到 `state.githubProject`
     - 每次命令动态绑定 `GH_TOKEN`，绝不篡改全局 `gh auth switch`
4. **多 CLI Worker 闭环（节省主模型额度）**
   - 内置适配器：`codex`、`droid`、`pi`、`claude`、`antigravity`
   - 后端自动为 Worker 创建隔离 Git Worktree，运行结束强制校验结构化 Handoff JSON（缺失或不合格标记 `ExitedWithoutHandoff`，优先 resume 原会话）。
   - 右侧边栏检测到 Worker 完成或提问时，可通过 `app.sendMessage()` 自动把结构化回报发回主会话，唤醒下一轮 Orchestrator 决策。

## 快速开始

### 环境要求

- Node.js >= 20（推荐 v22）
- `pnpm`
- GitHub CLI `gh`（如需 GitHub Projects v2 同步，请确保已包含 `repo` 与 `project` scopes）
- 按需安装任意本机 Coding Agent CLI：`codex`、`droid`、`pi`、`claude`（均未安装时可回退 `antigravity` 原生子代理）

### 构建与测试

```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
```

### 安装到 Antigravity

将本仓库软链接到全局插件目录（或在仓库内完成 `pnpm build` 后重启/刷新插件列表）：

```bash
ln -s /Users/g1n/dev/agy-workstream ~/.gemini/config/plugins/agy-workstream
```

安装后即可在 Antigravity 中：
- 使用 `/workstream` 启动 Orchestrator 工作流
- 在右侧边栏 **插件 > Workstream** 打开控制台

## 文档

- [AGENTS.md](./AGENTS.md) — 工程规范、目录地图与硬性约束
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — 状态机、GitHub Projects v2 双写协议、多 CLI Runner 与消息闭环架构设计
