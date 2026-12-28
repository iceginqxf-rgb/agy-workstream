# agy-workstream Architecture

This document defines the architecture of `agy-workstream`, adapting Factory Workstream orchestration mechanics to Antigravity's plugin, MCP App, and lifecycle hook primitives, while integrating a **standalone GitHub Projects v2 incremental sync layer** and **pluggable local Coding Agent CLIs**.

## 1. High-Level Topology

```text
┌─────────────────────────────────────────────────────────────────┐
│                    Antigravity Desktop                          │
│                                                                 │
│  ┌──────────────────────────┐    ┌───────────────────────────┐  │
│  │  Main Conversation       │◄───│  Right Sidebar (MCP App)  │  │
│  │  (Orchestrator Role)     │    │  ui://workstream/app.html │  │
│  │  • /workstream Skill     │    │  • Tasks (GitHub Kanban)  │  │
│  │  • PreToolUse/Stop Hooks │    │  • Agents Roster          │  │
│  └────────────┬─────────────┘    │  • Inbox (AskUser Queue)  │  │
│               │ MCP stdio        │  • Threads & Ledger       │  │
│               ▼                  │  • Workers & GitHub Config│  │
│  ┌──────────────────────────────┐└────────────┬──────────────┘  │
│  │  agy-workstream MCP Server   │◄────────────┘ app-only tools  │
│  │  (dist/server/index.js)      │  + app.sendMessage() wake-up  │
│  └──────┬────────────────┬──────┘                               │
└─────────┼────────────────┼──────────────────────────────────────┘
          │                │
          ▼                ▼
┌───────────────────┐  ┌──────────────────────────────────────────┐
│  File-as-Truth    │  │  Pluggable Multi-CLI Worker Runner       │
│  Store            │  │  • Auto-managed git worktrees            │
│  • tasks/TASK-N/  │  │  • codex / droid / pi / claude / agy     │
│  • ledger/        │  │  • JSONL event stream + Handoff gate     │
│  • handoffs/      │  │  • Interrupt & Resume by sessionId       │
│  • pending-q.json │  └───────────────────┬──────────────────────┘
│  • threads.jsonl  │                      │
│  • shared/        │                      ▼
└─────────┬─────────┘  ┌──────────────────────────────────────────┐
          └───────────►│  GitHub Projects v2 Sync (`gh` CLI)    │
                       │  • Scoped GH_TOKEN per owner             │
                       │  • Fishbone sub-issues (addSubIssue)     │
                       │  • Incremental single-flight auto-sync   │
                       └──────────────────────────────────────────┘
```

## 2. File-as-Truth Storage Layout

When bound to a workspace, state is stored under `<workspace>/.workstream/` (gitignored by default) or fallback `${WORKSTREAM_DATA_DIR}/workstreams/<workspaceHash>/` when no workspace is passed:

```text
.workstream/
├── state.json                  # Active orchestrator conversationId, workspaceRoot, taskSource, GitHub Project config
├── profiles.json               # Project orchestration mode, Worker selections and notification preference
├── pending-questions.json      # Non-blocking AskUser queue (Queued / Answered / Withdrawn / Dismissed)
├── attention-requests.json     # RequestAttention review items pointing to shared/ or task plan files
├── threads.jsonl               # Multi-thread updates emitted by post_update
├── ledger/
│   └── progress.json           # progressEstimate (0-100), current summary, history[]
├── tasks/
│   └── TASK-1/
│       ├── task.json           # Canonical task schema (5 statuses, stage, fields, 5-type links, githubIssue)
│       └── plan.md             # Orchestrator-authored plan & "Choices I made"
├── shared/                     # Cross-agent shared memory (deliverables, findings, contracts)
├── handoffs/
│   └── <workerId>.json         # Validated structured handoff JSON
├── runs/
│   └── <workerId>/
│       ├── meta.json           # WorkerRun metadata (CLI, model, effort, worktree, sessionId, status)
│       ├── events.jsonl        # Normalized stdout/stderr & parsed CLI events
│       ├── handoff-schema.json # Generated JSON Schema passed to CLIs supporting --output-schema
│       └── last-message.txt    # Final agent output captured for handoff extraction
└── worktrees/                  # Backend-managed isolated git worktrees (never shown as user input)
    └── <workerId>/
```

### Settings scope

`<pluginDataDir>/profiles.json` provides the global `uiLanguage` and a read-only initial Worker template. Uninitialized projects only preview this template. Reading profiles never seeds either file, compares timestamps across scopes or imports the legacy `worker-profiles.json` mirror.

`app_update_worker_profile` accepts a language change even without a binding. Project changes require an explicit, allowed absolute workspace root with `.workstream/state.json`. The first project save snapshots `delegationMode`, `defaultProfile`, `roleOverrides`, `autoNotifyOrchestrator` and a project `updatedAt`. Missing or invalid fields fall back to the template and then built-in defaults. The role table is selected as a whole so deleting an override with `null` persists. Mixed changes validate the root first and replace each file atomically, without a cross-file transaction.

On the first PreInvocation, the hook selects a unique active project matching the conversation and reads its mode before the template. Explicit `default` suppresses injection. Deduplication tracks the directory and mode per conversation.

### Workspace Resolution

The MCP server process outlives conversations, so the two kinds of caller resolve a missing `workspaceRoot` differently:

- **Sidebar entry points** (`open_workstream({})`, `app_get_snapshot({})`) use the host's MCP `listRoots()`. A host that declares the `roots` capability but reports no root gets an unbound snapshot. Entry points never use `cwd`. An unbound panel also lists the known projects, and picking one binds that panel.
- **Timestamp-gated active-context fallback**: `open_workstream({})` never reads `active-context.json` on a host without the `roots` capability — a file left over by a previous conversation must not re-open its project in a new panel, which is the cross-project hijack. Only `app_get_snapshot` may fall back, and only when the caller passes `acceptActiveContextAfter` (an ISO timestamp): the context binds only if its `updatedAt` parses and is not earlier than the gate (`null`/missing contexts and unparsable timestamps never bind). The panel sets its gate on mount, refreshes it when the user clicks "Connect Current Project" or "Disconnect", and passes it on every unbound poll, so a `/workstream` turn or any new message rewriting the context binds the panel within one poll interval. A project discovered through this shared file stays read-only in Settings until the panel explicitly confirms or initializes it. The **Disconnect / switch** button in the Settings project card clears the panel-side lock and gate only; nothing on the server or in the project changes.
- **Model-side tools** go through `resolveRuntime`, which still falls back to `active-context.json`, then `cwd`.

Both paths reject the home, filesystem root, temp and system directories themselves (`isDisallowedWorkspaceRoot`; projects underneath them stay valid). Entry points answer with `workspaceBlockedReason: 'non_project_dir'`, other tools fail with a readable message, and nothing is written there.

## 3. Task State Machine & GitHub Projects v2 Sync Contract

### Task Source Isolation

`state.taskSource` is `native` (default) or `github_project`. Every `TaskRecord` and `WorkerRunMeta` carries the source it was created under, and only the active one is visible and actionable.

- **Legacy inference** (`inferStateTaskSource` / `inferRecordTaskSource`): a state without the field follows `githubProject.enabled`; a record without it follows the state. Reads never rewrite files. Before the source changes, the inferred value is written into every record, so old tasks keep their source.
- **Scoping**: snapshot, `list_tasks`, `list_workers`, Inbox, Threads and handoffs show the active source. Entries that name no task stay visible. `listAllTasks` / `listAllWorkers` are for bookkeeping only (ID allocation, the single-writer slot, the switch gate, PR matching).
- **Enforcement**: task and worker tools go through `requireActiveTask` / `requireActiveWorker`; a worker must also share its task's source, and a parent its child's.
- **Switching** (`github_bind_project` / `app_bind_github_project`, `app_unbind_github_project`): refused while any worker of either source is `running` or `pending`. Nothing is deleted. Unbinding changes neither Issues nor the board; it clears `owner` / `repo` and keeps `projectId`, so rebinding the same board reuses its item IDs and a different board gets the existing Issues added.
- **Sync gate**: in `native` mode there are no Issue or Project calls (pull, push, auto-sync, issue close), and a native task is never pushed even while a board is bound. PR listing, linking and merging work in both modes.

### Canonical Mapping

| Workstream `status` | GitHub Project v2 `Status` | Meaning |
| --- | --- | --- |
| `todo` | `Todo` | Ready to be started |
| `in_progress` | `In Progress` | Worker actively executing |
| `in_review` | `In Review` | Waiting on human decision, spec approval, PR review, or verification |
| `done` | `Done` | Accepted / merged |
| `canceled` | `Canceled` | Dropped (retains history) |

UI additionally computes a derived `Waiting` group for tasks that have an active worker awaiting input or a pending AskUser question.

### GitHub Projects v2 Compatibility Rules

1. **Scoped `GH_TOKEN`**: Every `gh` call resolves `gh auth token -u <owner>` and injects it into the child process `env.GH_TOKEN`. `gh auth switch` is never called.
2. **Fishbone Tree**: If a task specifies `parentTaskId` and both parent and child have GitHub Issue numbers, `GitHubProjectSync` executes GraphQL `addSubIssue` (`GraphQL-Features: sub_issues`).
3. **Incremental single-flight sync**: `syncAllTasks()` pulls remote board items, reconciles remote → local via `reconcileRemoteProjectItems`, then pushes only the subset selected by `selectTasksNeedingPush` (unlinked tasks, missing remote items, status mismatches, or missing `projectItemId`/`nodeId`). Concurrent triggers coalesce via `syncInFlight`; `isSyncing()` exposes the in-flight state and `maybeAutoSync(minIntervalMs)` fires a throttled background sync.
4. **Transient retry & error classification**: `runGh` retries EOF/timeout/5xx/`ECONNRESET`/`ETIMEDOUT`/network errors up to 2 times with exponential backoff. `classifyGitHubError` maps raw stderr into `network` / `auth` / `not_found` / `unknown`, persisted as `lastError` / `lastErrorCode` / `lastErrorDetail` on `state.githubProject` and cleared on success.
5. **No hardcoded agent badges**: The plugin never posts `<!-- rail:agent ... -->` or similar attribution comments; agent badges belong in user-controlled skills (e.g. `rail-kanban`).

## 4. Multi-CLI Worker Lifecycle & Closed Loop

### Adapter Interface

Each provider in `server/workers/adapters.ts` implements:

- `detect()`: Checks binary availability on `PATH` and standard macOS install locations (`~/.local/bin`, `/opt/homebrew/bin`, `~/.amp/bin`).
- `buildStartCommand(spec)`: Builds `{ command, args, env }` for headless non-interactive execution.
- `buildResumeCommand(spec, sessionId, message)`: Builds `{ command, args, env }` for resuming/steering the same CLI session.
- `parseEventLine(line)`: Extracts session IDs, readable activity lines, errors, and candidate handoff JSON.

### Supported Providers

| Provider ID | Binary | Default Flags | Resume |
| --- | --- | --- | --- |
| `codex` | `codex` | `exec --json -m <model> -c model_reasoning_effort=<effort> --output-schema <file> -o <file> -C <worktree>` | `codex exec resume <sessionId> ...` |
| `droid` | `droid` | `exec -o stream-json -m <model> -r <effort> --cwd <worktree>` | `droid exec -s <sessionId> ...` |
| `pi` | `pi` | `--model <model> --thinking <effort> --print <prompt>` | `--session <sessionId>` |
| `claude` | `claude` | `-p --output-format stream-json --model <model>` | `--resume <sessionId>` |
| `antigravity` | *(native)* | Returns structured `invoke_subagent` brief for the host AGY agent | `send_message` to `conversationId` |

### Zero-Directory-Exposure Principle

Users never configure worktree roots, shared folders, or handoff file paths. They select:

- Default & per-role **Provider** (`codex` / `droid` / `pi` / `claude` / `antigravity`)
- **Model** (editable preset or custom ID)
- **Reasoning / Thinking Effort** (`low` / `medium` / `high` / `xhigh`)

### Closed-Loop Handoff & Wake-Up

1. Orchestrator calls `create_task` → writes `plan.md` → calls `spawn_worker(taskId, prompt, role?)`.
2. Backend creates an isolated git worktree under `.workstream/worktrees/<workerId>` (or falls back to the workspace root without a git repo or first commit, where writing workers run one at a time), writes `handoff-schema.json`, injects shared-folder & handoff instructions into the brief, spawns the CLI detached in the background, and updates the task status to `in_progress`.
3. Worker runs and exits; runner parses `last-message.txt` / JSONL output / `handoffs/<workerId>.json` and validates strictly against `HandoffSchema`.
   - Valid handoff → `state = "completed"`, task moves to `in_review` (if `returnToOrchestrator` or `partial`) or keeps ready for orchestrator acceptance.
   - Missing or invalid handoff → `state = "failed"`, `failureReason = "worker_exited_without_handoff"` (Orchestrator should prefer `send_worker_message` / resume over spawning a brand-new worker).
4. The right-sidebar MCP App polls `app_get_snapshot`. When a worker finishes with an unacknowledged event, it always marks the notification delivered (via `app_ack_worker_event`) and invokes `app.sendMessage()` to wake the main AGY Orchestrator conversation with the concise structured summary.

## 5. Non-Blocking AskUser Queue & Ownership

- `queue_ask_user` appends 1–4 questions (each requiring `context`, options without `Other`, first option `(Recommended)`) to `pending-questions.json` and returns immediately so the Orchestrator can keep coordinating unrelated tasks.
- When the user submits answers in the **Inbox** tab, the sidebar invokes `app_answer_question` to persist the answer, then calls `app.sendMessage()` targeting the main conversation so the Orchestrator resumes with the user's decision.
- `withdraw_ask_user` cancels stale questions; omitting `questionSetId` lists pending sets.

## 6. Lifecycle Hooks

- `hooks/pre-tool-use.mjs`:
  - Immediately returns `{}` if no active workstream matches `conversationId` (zero impact on regular chats).
  - For active Orchestrator sessions, denies direct file edit tools (`write_file`, `edit_file`) targeting workspace source code outside `.workstream/`.
- `hooks/stop-check.mjs`:
  - Immediately returns `{}` if inactive or `continuationActive` is `true`.
  - Reminds the Orchestrator if there are unacknowledged completed workers or tasks needing status/ledger review.
