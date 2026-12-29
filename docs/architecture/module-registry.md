# 模块注册表

last-verified: 2026-12-29

沿用 TASK-83 第 3 节的八组职责，按 `71b1e0c` 复核。范围为 `server/`、`ui/`、`hooks/`、`scripts/` 的 86 个受版本控制文件，另加 `claude-code/` 的 2 个脚本和 13 个侧栏文件。相对报告的 65 项，新增登记 `question-answers.ts`、`pr-approval.ts`、`worktree-cleanup.ts`、`worktree-release.ts`、`skill-routing.ts`、`skill-approvals.ts`、`plugin-data.mjs`、`cleanup-worktrees.mjs`、`project-root.ts`、`worker-owner.ts`、`worker-host.ts` 和 `hosted-runner.ts`。入口与领域分开统计，目录位置不决定依赖方向。

下表约束跨组源码引用，包括类型和重导出。只允许所列方向，禁止列强调容易误用的边界。组内可以复用，不能引入环。测试名相对 `tests/`，均以 `.test.ts` 结尾。

| 模块 / 状态 / 文件数 | 职责与公共入口 | 允许依赖 | 禁止依赖 | 契约测试 | last-verified |
| --- | --- | --- | --- | --- | --- |
| MCP 入口 · 在用 · 3 | `server/index.ts` 注册 stdio 工具、快照、`ui://workstream/app.html`，`server/project-root.ts` 把 Claude Code 的会话 worktree 归到主检出目录，`server/page-server.ts` 在本机端口向 Claude 内置浏览器提供同一网页 | 领域、存储、GitHub、Workers，读取构建后的 HTML | UI 源码、Hook 与脚本实现 | `entry-guard`、`task-source`、`claude-code` | 2026-12-29 |
| 领域 · 在用 · 4 | `server/types.ts`、`schemas.ts`、`task-status.ts`、`question-answers.ts` 定义类型、校验、状态和答复归一化 | 无跨组依赖 | 存储、编排、UI，浏览器入口禁止 Node 传递依赖 | `project-status`、`handoff-schema`、`inbox-actions` | 2026-12-28 |
| 存储 · 在用 · 1 | `server/storage.ts` 的 `WorkstreamStore` 管理配置、任务源、运行记录与 Inbox | 领域 | GitHub、Workers、MCP 入口、UI | `project-scope`、`task-source` | 2026-12-28 |
| GitHub · 在用 · 3 | `server/github/` 的 `GitHubProjectSync`、`remote-url.ts`、`pr-approval.ts` 处理同步、远端解析与审批，UI 和 MCP 共用 `mergeAction` 判定 | 领域、存储的类型和 `legacyStatusPending`，审批入口仅依赖领域 | Workers、MCP 入口、UI，审批入口禁止进程与磁盘访问 | `github-project-list`、`project-status`、`merge-safety`、`inbox-actions`、`task-source` | 2026-12-28 |
| Workers · 在用 · 13 | `server/workers/` 的 `WorkerRunner`、`WorkerCliAdapter`、`detectWorkspaceCapabilities`、`parseWorkerTranscript`、`runMergeAndVerifyPipeline`、`cleanupMergedHead` 负责执行与交付，`WorkerRunner.releaseAbandonedWorktrees` 由 MCP 入口定时调用，回收已结束任务的失败或取消 Worker 目录。Claude Code 用 `HostedWorkerRunner`，由独立进程 `worker-host.ts` 运行 Worker，`worker-owner.ts` 约定归属 | 领域、注入的存储和 GitHub 接口类型、GitHub 远端解析器 | MCP 入口、UI、直接构造同步客户端 | `cli-adapters`、`adaptive-delivery`、`phase3-pipeline`、`merge-safety`、`worktree-release`、`worker-steer`、`claude-code` | 2026-12-29 |
| UI · 在用 · 59 | `ui/index.html` → `main.tsx` → `App.tsx`，侧栏和 MCP App 桥接。`ui/utils/`、`ui/types.ts` 和 `ui/i18n/translate.ts` 不含 React，两个侧栏共用。`ui/utils/page-host.ts` 在 Claude 内置浏览器里代替 MCP App 宿主 | 领域的状态与答复入口、GitHub 的纯审批入口，其他操作走 MCP | Node、存储、同步客户端、Runner、宿主文件系统 | `ui-sidebar`、`inbox-actions`、`settings-browser`、`session-conversation` | 2026-12-28 |
| Hooks · 在用 · 4 | `hooks.json` 调用 `hooks/` 的 track-workspace、pre-tool-use、stop-check，共用 plugin-data 定位数据 | 无跨组导入，使用 stdin/stdout 和磁盘协议 | 直接载入 server、UI 或调用其他常驻进程 | `core`、`delegation-mode`、`project-scope` | 2026-12-28 |
| Claude Code 适配 · 在用 · 2 | `claude-code/hook.mjs` 转换 Hook 载荷，`claude-code/mcp-server.mjs` 启动 MCP 服务，由 `.claude-plugin/plugin.json` 和 `claude-code/hooks.json` 引用 | 以子进程运行 `hooks/` 脚本，载入构建后的 `dist/server/index.js` 和 `dist/server/project-root.js` | 复制 Hook 或服务端规则，被 server、UI、hooks 引用 | `claude-code` | 2026-12-29 |
| Claude Code 侧栏 · 在用 · 13 | `claude-code/sidebar/register.ts` 由 `claude-code/hooks.json` 的 `modules` 引用，Claude Code 直接载入 TypeScript。`sidebar.ts` 管状态和操作，`icons.ts` 存图标，其余文件各画一个面板 | `ui/utils/`、`ui/types.ts`、`ui/i18n/translate.ts`、领域的状态入口，其他操作走 MCP | npm 包、React、Node、`ui/components/`，`register.ts` 以外的文件禁止使用 `$` | `claude-sidebar` | 2026-12-29 |
| Scripts · 在用 · 3 | `scripts/watch-worker.mjs` 观察单人或波次，`scripts/doctor.mjs` 诊断环境，`scripts/cleanup-worktrees.mjs` 预览和清理工作树与历史引用 | 无跨组导入，通过 CLI 和运行文件交互 | 依赖服务启动、导入 UI 或 Hook 实现 | `core`、`phase1-diet` 覆盖 watcher，`cleanup-worktrees` 覆盖清理脚本，doctor 缺专测 | 2026-12-28 |

## 边界与已知偏差

- MCP 入口与领域使用 Zod 4。工具对象通过 `toolObject` 声明已知字段，保留运行时忽略多余字段的行为。角色覆盖按需提交，只有更新时可用 `null` 清除单个角色。`entry-guard` 经 stdio 验证工具清单、参数报错与配置写入，`handoff-schema` 独立验证 Worker 严格输出契约。
- UI 仅能直接引用 `server/task-status.ts`、`server/question-answers.ts`、`server/github/pr-approval.ts` 三个纯入口。[ADR 001](adr/001-shared-status-boundary.md) 记录状态边界。Workers 使用的 `remote-url.ts` 会读取 SSH 配置，不能复用于浏览器。
- 快照类型在两端分别维护。变更 `server/types.ts` 时同步检查 `ui/types.ts` 与旧数据回退。Hooks 和 watcher 独立读写文件，变更任务源、配置或元数据布局时，需核对隐藏任务源和损坏文件处理。UI 产物加载、文件协议和跨进程调用另行核对，不计作源码导入。
- Workers 组另有 `skill-routing.ts`（发现、选取与脱敏）和 `skill-approvals.ts`（共享前的用户批准，2026-12-29 新增），契约测试为 `skill-routing`。批准记录只经仅限侧栏的工具读写，MCP 入口不得把待批准的卡片放进模型可见的结果。
- 增删或移动模块时同步列明消费者、迁移方式、回归测试与清理结果。保持 `dist/server/index.js` 和 `dist/ui/index.html` 入口稳定。
