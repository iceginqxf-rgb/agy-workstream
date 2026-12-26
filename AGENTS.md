# AGENTS.md — agy-workstream

Instructions and engineering guardrails for coding agents working in this repository.

## Project Mission

`agy-workstream` is an Antigravity plugin implementing a Factory Workstream–style orchestrator workflow:

- The **main Antigravity conversation** acts as the **Orchestrator** (plans, decomposes deliverables into tasks, spawns/resumes workers, reviews structured handoffs, asks the user only for real decisions).
- The **right sidebar (MCP App `aux_pane`)** acts as the **Workstream Control Plane** (Tasks Kanban synced with **GitHub Projects v2**, live Workers roster, non-blocking Inbox `AskUser` queue, Threads & Ledger, and Workers & GitHub Settings).
- **Local Coding Agent CLIs** (`codex`, `droid`, `pi`, `claude`, plus native `antigravity` subagent fallback) run as isolated background workers in backend-managed git worktrees so Gemini quota can be conserved and models/effort levels can be switched per role.

## Repository Map

```text
agy-workstream/
├── plugin.json                 # Antigravity plugin manifest (strictly allowed fields only)
├── mcp_config.json             # Stdio MCP server registration (${PLUGIN_ROOT}, ${PLUGIN_DATA})
├── hooks.json                  # PreToolUse & Stop lifecycle hooks
├── hooks/
│   ├── pre-tool-use.mjs        # Runtime guardrails for active Orchestrator sessions
│   └── stop-check.mjs          # Turn-end reminder for dirty tasks / pending completions
├── skills/workstream/SKILL.md  # /workstream Orchestrator playbook
├── agents/ws-worker.md         # Built-in Antigravity worker fallback subagent
├── rules/AGENTS.md             # Always-on plugin rule when enabled
├── assets/logo.svg             # Square plugin icon (high contrast, ~10% margin)
├── server/
│   ├── index.ts                # MCP Server + ui://workstream/app.html resource + tools
│   ├── types.ts                # Shared TypeScript interfaces
│   ├── schemas.ts              # Zod validation schemas (Task, Handoff, AskUser, GitHub Project, etc.)
│   ├── storage.ts              # File-as-truth WorkstreamStore
│   ├── github/github-sync.ts   # GitHub Issues + Projects v2 incremental sync via `gh`
│   └── workers/
│       ├── types.ts            # WorkerCliAdapter contracts
│       ├── adapters.ts         # codex / droid / pi / claude / antigravity adapters
│       └── runner.ts           # Background worker process, git worktree & handoff runner
├── ui/
│   ├── index.html
│   ├── main.tsx
│   ├── App.tsx                 # MCP App bridge + 5-tab sidebar shell
│   ├── styles.css              # Host theme variables & monochrome adaptive styling
│   ├── types.ts                # Snapshot types mirroring server responses
│   └── components/             # Tasks, Agents, Inbox, Threads/Ledger, Settings panels
├── tests/core.test.ts          # Node test runner suite
└── docs/ARCHITECTURE.md        # Detailed protocol and lifecycle architecture
```

## Development Commands

```bash
pnpm install        # Install dependencies
pnpm typecheck      # Type-check server, UI, and tests
pnpm build          # Build dist/server/index.js and single-file dist/ui/index.html
pnpm build:server   # Build MCP server only
pnpm build:ui       # Build single-file MCP App UI only
pnpm test           # Run tests (node --test)
pnpm dev:ui         # Vite dev server for UI iteration
```

## Strict Engineering Guardrails

1. **`plugin.json` schema**: Only include allowed top-level fields (`name`, `displayName`, `description`, `logo`, `suggestedPrompts`, `version`, `author`, `homepage`, `repository`, `disabled`). Unknown top-level fields are silently discarded by Antigravity.
2. **Hook protojson contract (`hooks/*.mjs`)**:
   - All stdin/stdout keys MUST use **camelCase** matching Antigravity's hook schemas.
   - Always emit valid JSON to stdout and exit `0` when failing open.
   - Inactive conversations (no active workstream state) MUST immediately return `{}`.
   - `PreToolUse` blocks only via `{"decision":"deny","reason":"..."}`.
   - `Stop` continues only when `continuationActive` is `false`.
3. **GitHub Projects v2 CLI multi-account safety**:
   - NEVER call `gh auth switch`.
   - Always scope `GH_TOKEN` per command: `gh auth token -u <owner>` with fallback to `gh auth token`.
   - Preserve canonical GitHub Project v2 Status options: `Backlog`, `Todo`, `In Progress`, `In Review`, `Done`, `Canceled`.
   - Do NOT hardcode agent-attribution HTML comments (e.g. `<!-- rail:agent ... -->`) inside the plugin; that belongs in user-controlled skills such as `rail-kanban`.
4. **Zero-directory-exposure UX**:
   - Do NOT ask users to configure workspace directories, git worktree paths, shared folder paths, or handoff schema file paths in the Settings UI.
   - Users only select **Coding Agent CLI**, **Model**, **Thinking/Reasoning Effort**, and **GitHub Project binding**. Auto-waking the Orchestrator on worker completion is always enabled as a core loop invariant; all directories and worktrees are managed automatically by the backend.
5. **MCP App CSP & Isolation**:
   - `dist/ui/index.html` MUST compile to a single self-contained HTML document via `vite-plugin-singlefile` (under 10 MiB).
   - Register `app.ontoolinput`, `app.ontoolresult`, `app.onhostcontextchanged` BEFORE calling `app.connect()`.
   - Do not rely on `localStorage`, `IndexedDB`, or cookies for persistent state; persist everything via MCP app-only tools.
   - Use host CSS variables (`--color-background-*`, `--color-text-*`, `--color-border-*`, `--font-sans`) with safe light/dark fallbacks.

## Roadmap

- **Phase 1 (Current MVP Skeleton)**: Core MCP server, file-as-truth store, Handoff Zod gate, 5 CLI adapters + background worktree runner, GitHub Projects v2 incremental sync via `gh`, hooks, `/workstream` skill, and 5-tab right-sidebar MCP App UI.
- **Phase 2 (Hardening & Live Loops)**: Real-time SSE/incremental transcript tailing, `pi` CLI native JSON event parser alignment, automated PR CI/review follow-through, GitHub webhook/Actions sync installer helper, silent check-in cron templates.
- **Phase 3 (Multi-Workstream & Fleet)**: Switching multiple workstreams in the sidebar, Fishbone Epic progress analytics, cost/quota telemetry per CLI provider.
