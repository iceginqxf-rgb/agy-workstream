# harness-workstream Architecture

last-verified: 2026-12-29

This document defines the architecture of `harness-workstream`, adapting Factory Workstream orchestration mechanics to Antigravity's plugin, MCP App, and lifecycle hook primitives, while integrating a **standalone GitHub Projects v2 incremental sync layer** and **pluggable local Coding Agent CLIs**.

## 1. High-Level Topology

```text
Antigravity Desktop
├── Main conversation (/workstream Orchestrator)
│   ├── Background watcher → host task notification → review handoff
│   └── Lifecycle hooks → workspace tracking, tool guard, Stop reminder
└── Sidebar MCP App (ui://workstream/app.html)
    ├── Always open: Tasks, Agents, Inbox
    ├── Tab menu: PRs, Files, Settings
    └── Dynamic worker sessions

Main conversation (stdio) + sidebar (app-only tools)
                   ↓
MCP server (dist/server/index.js)
├── WorkstreamStore → tasks, pending-questions.json, threads, ledger
├── WorkerRunner → worktrees, CLI sessions, events, handoffs
└── GitHubProjectSync → gh → Issues, Projects v2, PRs
```

The six built-in panels have no ThreadsTab. `post_update` and `update_ledger` maintain backend history. Use the main conversation for visible summaries and Inbox for decisions or document review. The [module registry](architecture/module-registry.md) lists public entry points and dependency rules.

## 2. File-as-Truth Storage Layout

When bound to a workspace, state is stored under `<workspace>/.workstream/` (gitignored by default) or fallback `${WORKSTREAM_DATA_DIR}/workstreams/<workspaceHash>/` when no workspace is passed:

```text
.workstream/
├── state.json                  # Active orchestrator conversationId, workspaceRoot, taskSource, GitHub Project config
├── profiles.json               # Project orchestration mode, Worker selections and compatibility flag
├── pending-questions.json      # Non-blocking AskUser queue (Queued / Answered / Withdrawn / Dismissed)
├── attention-requests.json     # RequestAttention review items pointing to shared/ or task plan files
├── threads.jsonl               # Multi-thread updates emitted by post_update
├── ledger/
│   └── progress.json           # progressEstimate (0-100), current summary, history[]
├── tasks/
│   └── TASK-1/
│       ├── task.json           # Task status, stage, fields, links and GitHub Issue reference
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

The project file `.workstream/profiles.json` stores mode, default CLI / model / effort and role overrides. A saved model applies only to the CLI it was saved for. When `spawn_worker` names another CLI without a model, the worker gets the first model that CLI offers. Settings also supports known project selection and task source / board binding. `autoNotifyOrchestrator` round-trips for compatibility and does not control the watcher or Stop.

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
| `backlog` | `Backlog` | Deferred work |
| `todo` | `Todo` | Ready to be started |
| `in_progress` | `In Progress` | Worker actively executing |
| `in_review` | `In Review` | Waiting on human decision, spec approval, PR review, or verification |
| `staging` | `Staging` | Staged for verification |
| `done` | `Done` | Task closed |
| `canceled` | `Canceled` | Dropped (retains history) |

[Shared status contract](architecture/adr/001-shared-status-boundary.md) defines these seven native statuses. Bound boards preserve option order and IDs. Unmatched or ambiguous options use `gh:<project>:<option>` with each ID URI-encoded. An empty option (`gh:<project>:`) denotes Unset. Unset and missing columns retained for existing tasks are read-only. Without a status field ID, board options are also read-only.

The store derives `waitingTaskIds` from waiting workers and pending questions with a task ID. The UI groups them under `Waiting` without writing an eighth status.

### GitHub Projects v2 Compatibility Rules

1. **Scoped `GH_TOKEN`**: Every `gh` call tries `gh auth token -u <owner>` then `gh auth token` as fallback and injects it into the child process `env.GH_TOKEN`. If neither lookup succeeds, the sync command fails before execution. `gh auth switch` is never called.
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
| `pi` | `pi` | `pi --mode json --model <model> --thinking <effort> --print <prompt>` | `pi --mode json --session <sessionId> --model <model> --thinking <effort> --print <message>` |
| `claude` | `claude` | `-p --output-format stream-json --model <model>` | `--resume <sessionId>` |
| `antigravity` | *(native)* | Returns structured `invoke_subagent` brief for the host AGY agent | `send_message` to `conversationId` |

### Skill Sharing Approval

- A dispatch adds the name, description and path of matching skills to the brief only after the user approves each one. This applies to every source: project, `~/.agents/skills`, `~/.gemini/config/skills` and the plugin itself.
- A matching skill without a decision is left out and queued as an Inbox card. An explicit `skills` request fails with the usual unavailable error until every named skill is approved. Automatic matching raises at most as many cards per dispatch as the role may receive skills.
- `server/workers/skill-approvals.ts` binds a decision to the provider, name, description and canonical path, with project skills identified by project root and relative path. A change to any of them asks again. A refusal is kept. `reset_skill_approval` forgets the decision and never grants one.
- Requests and decisions live in `skill-approvals/` in the plugin data directory (mode `0600`). Only the app-only snapshot shows the cards and only `app_answer_question` decides them. The reply sent to the main conversation has the answer without the skill's details.
- Approval controls what Workstream sends. It does not limit native skill discovery or file access of a CLI, and a session that already received a skill keeps it.

### Zero-Directory-Exposure Principle

Users never configure worktree roots, shared folders, or handoff file paths. They select:

- Default & per-role **Provider** (`codex` / `droid` / `pi` / `claude` / `antigravity`)
- **Model** (editable preset or custom ID)
- **Reasoning / Thinking Effort** (provider-specific)

### Closed-Loop Handoff & Wake-Up

1. The Orchestrator creates a task and writes `plan.md`. By default `spawn_worker` inlines it. With `includePlan=false`, the caller supplies the full assignment.
2. The backend prepares an isolated worktree on `ws/<workerId>` when Git has a commit. Otherwise it serializes writing workers in the workspace. It prepares the handoff schema and brief, advances only `todo` to `in_progress` and launches an external CLI or returns a native subagent brief.
3. Immediately after each external launch or resume, the Orchestrator starts `node scripts/watch-worker.mjs <workerId> [moreIds...] --workspace <workspaceRoot>` as a host background task. It polls run metadata and exits to notify the host. A wave barrier can finish early on failure or tail grace expiry. Inspect each result and reattach a watcher for unfinished or resumed workers.
4. The runner validates structured output against `HandoffSubmissionSchema`. After applicable retries, success and partial handoffs yield `completed`, a failure handoff yields `failed`. Returning control or reporting a non-success requests review for tasks in `todo` or `in_progress`. A normal assignment exiting zero without a valid handoff fails with `worker_exited_without_handoff`. A nonzero exit without one yields `process_error`. A successful direct user turn may finish without a handoff.
5. Review the specific worker via `list_workers({workerId})` or `get_worker_logs` to acknowledge it. Prefer `send_worker_message` to recover the same session. Sidebar polling refreshes state. Manual Report calls `app.sendMessage()` then `app_ack_worker_event`. Stop provides a fallback even when the sidebar is closed.
6. Record merge outcome, verification and user acceptance separately. The merge pipeline can skip verification or run only available scripts. Check actual results even if a task is `done`. Record release evidence separately in the [workflow profile format](workflow-profile.md).

### Releasing worktrees

After a confirmed merge, `cleanupMergedHead` removes the worktree and branch of the exact merged revision. Workers that never deliver are covered by `WorkerRunner.releaseAbandonedWorktrees`, which the server runs 30 seconds after it first opens a project and then every 10 minutes. What to release follows from the records on disk, so nothing is queued and a restart loses nothing.

- **Candidates**: `failed` and `interrupted` workers of the active source whose task is `done`, `canceled` or deleted, and `completed` workers of a canceled or deleted task. While a task is open, its workers may be resumed and are left alone.
- **Kept in any case**: a live process, a resume in progress, an active worker on the same task, a native subagent that was only marked as stopped, a worker that ended less than 10 minutes ago, uncommitted or untracked files, a locked worktree, submodules, another branch or an unfinished Git operation. Ignored files keep the directory too, except directories named `node_modules` or `dist`.
- **Only the directory goes.** It is first renamed to `worktrees/.released-<workerId>`, then unregistered and deleted, so an interrupted release never leaves half a directory at the worker's path. The next pass finishes it. The branch `ws/<workerId>` stays with all commits, pushed or not, and `scripts/cleanup-worktrees.mjs` can retire it later. The run log records `worktree_released`.
- **Resuming** such a worker checks its branch out again at the same path. An existing directory without its own `.git` is refused, because Git commands there would reach the main checkout. `runs/<workerId>/worktree.lock` keeps a release and a resume apart, also between servers.

## 5. Non-Blocking AskUser Queue & Ownership

- `queue_ask_user` appends 1–4 questions (each requiring `context`, options without `Other`, first option `(Recommended)`) to `pending-questions.json` and returns immediately so the Orchestrator can keep coordinating unrelated tasks.
- For a PR wave without a `taskId`, each single-choice question can specify `mergeAction: { optionIndex: 0, repo: "org/repo", prNumbers: [178, 179] }`. The index is zero-based and each list contains 1–20 distinct positive integers. Once any question specifies an action, the entire card skips prose inference. Every question must authorize the same current repository through its designated option. Custom answers and mixed cards go to the Orchestrator. The server rechecks the stored choices and ordered targets before recording approval.
- Inbox persists ordinary answers through `app_answer_question` and buffers them for delivery via `app.sendMessage()` when the queue clears. Recognized delivery approvals go through `app_merge_and_verify`.
- `withdraw_ask_user` cancels stale questions; omitting `questionSetId` lists pending sets.

## 6. Lifecycle Hooks

- `hooks/track-workspace.mjs` handles SessionStart and PreInvocation discovery and mode reminders.
- `hooks/pre-tool-use.mjs`:
  - Immediately returns `{}` if no active workstream matches `conversationId` (zero impact on regular chats).
  - For active Orchestrator sessions, denies direct file edit tools (`write_file`, `edit_file`) targeting workspace source code outside `.workstream/`.
- `hooks/stop-check.mjs`:
  - Only continues for an active conversation with explicit `continuationActive=false`. Missing, null and other values return `{}`.
  - For the active task source, unacknowledged failures take priority even with running workers. Unacknowledged completions trigger a reminder only once no workers are running.

## 7. Hosts

Antigravity reads `plugin.json`, `mcp_config.json` and `hooks.json`. Claude Code reads `.claude-plugin/plugin.json`, which declares the MCP server inline and points to `claude-code/hooks.json`. Both load `skills/` and `agents/`. Project state in `.workstream/` is shared, so a project has one Orchestrator at a time: the last `open_workstream` with a conversation ID wins. The plugin data directory is separate per host.

| Concern | Antigravity | Claude Code |
| --- | --- | --- |
| MCP server | `dist/server/index.js`, outlives conversations | `claude-code/mcp-server.mjs` loads the same file, one process per session |
| Project of a call without `workspaceRoot` | Host roots, then `active-context.json` | Only `WORKSTREAM_PROJECT_DIR`, which `claude-code/mcp-server.mjs` takes from the process's own `CLAUDE_PROJECT_DIR`. The manifest's value can name the folder of a spare session that Claude prepared ahead of time. If the folder is gone, the project that the session opened by name. Roots can name a session worktree, and `active-context.json` a session in another project |
| Session worktree | None | Belongs to the project of its main checkout, also when a call names it (`server/project-root.ts`), unless it has a workstream of its own |
| Hooks | `hooks/*.mjs` | `claude-code/hook.mjs` translates and runs the same scripts |
| Mode reminder | `PreInvocation` → `injectSteps` | `UserPromptSubmit` → `additionalContext` |
| Edit guard | `write_file`, `edit_file` | `Write`, `Edit`, `NotebookEdit`, not in subagents |
| Turn-end check | `continuationActive` → `continue` | `stop_hook_active` → `block` |
| Orchestrator ID | Conversation ID | Session ID, filled into `SKILL.md` by the host |
| Worker process | Child of the server | Detached host, which outlives the session |
| Watcher | `run_command` task | Bash with `run_in_background`, which wakes the session on exit |
| Native subagent | `invoke_subagent` | Agent tool with `harness-workstream:ws-worker` |
| Sidebar | MCP App `aux_pane`, `ui/App.tsx` | Desktop: the same `ui/App.tsx` in the Browser pane, served by `server/page-server.ts`. Elsewhere: mod pane, `claude-code/sidebar/` |

In Claude Code the page is not an MCP App. There each `app_*` call of an app passes Claude's permission check, and a poll every 3 seconds soon reaches the limit of refusals, after which Claude cuts the page off. So `app_open_page` starts `PageServer` on a random port of `127.0.0.1`, and `register.ts` opens the address with the desktop app's own `Claude Browser` server. `ui/utils/page-host.ts` stands in for the MCP Apps host:

- The page can start agents and merge, so each data request needs a token of 256 bits, which reaches the page in the URL fragment. Host and Origin are checked too. The page may call `app_*` tools only, and reads files only inside the project and its worktrees.
- The page's calls run in the server without Claude's permission prompts, like those of the mod pane.
- Only a mod can start a turn. `sendMessage` posts to the server, `register.ts` collects it every 3 seconds with `app_take_page_messages`, submits it, and answers with `app_settle_page_message` once the turn has started or was refused. The page asks for all outcomes in one short request, because a browser opens only six connections to one address and a turn can take minutes to start. The page keeps refused answers for "Send now", and acknowledges a worker only after its report started a turn.
- The page starts on the project of its session: the folder that the session started in, or, if that is gone, the one that `open_workstream` named. A page that shows no project yet follows on its next poll. The user can switch in Settings.
- The watcher and the worker hosts do not know the page, so closing it changes nothing for them. `tests/claude-code.test.ts` runs this loop with a real browser when `CHROME_BIN` is set.

The tool `workstream` shows the same page as an MCP App beside the conversation, when the user asks for it, presses the row above the prompt, or runs `/workstream-sidebar`. Neither a mod nor the panel's "+" menu can open an MCP App, so `register.ts` submits a prompt for them, which costs a turn. The page still needs a press in it to move beside, because Claude counts only that one. Once a session shows the page that way, `open_workstream` no longer opens the Browser pane, which would take its place. Claude titles the pane with the tool's name and the plugin's name. In the conversation the page is a card that asks for no data. Its button moves the page beside, which Claude allows only after a press. `ClaudeAppHost` in `ui/utils/page-host.ts` counts failures for each tool that the page polls. After two in a row it stops calling that tool, before Claude cuts the page off, names it, and offers a retry. A poll that still waits for the person's answer is not sent again. Clicks there pass Claude's permission check, so the user decides in Claude's settings which `app_*` tools to allow. To drop this view, remove that tool, `ClaudeAppHost`, and `askForPage` in `register.ts`.

Where the Browser pane is missing, the sidebar is a [mod](https://code.claude.com/docs/en/plugins/mods/overview): `claude-code/hooks.json` lists `sidebar/register.ts` under `modules`, and Claude Code loads the TypeScript as it stands, without a build. Its parts:

- `register.ts` is the only file that uses the mods API (`$`). It opens the page or the pane on `/workstream-sidebar browser` and after `open_workstream`, unless the session shows the embedded page. It polls every 3 seconds while the pane is open. A pane that opens without a press waits unseen while the window is narrow (`isPlaced: false`), so while it is not on screen `register.ts` draws a launcher row above the prompt, reads the snapshot every fifth beat for its counts, and reports the reason.
- `sidebar.ts` holds the state and actions, the counterpart of `ui/App.tsx`. It calls the same `app_*` tools and reaches Claude Code through the `Host` interface, so `tests/claude-sidebar.test.ts` runs it with a fake.
- `icons.ts` holds the icons as SVG text. Only the desktop app draws SVG and fills. A Box with a border gets 12px above and below there unless it sets its own padding. The terminal and VS Code get glyphs from `kit.ts`. Long groups show 100 rows at a time, because Claude Code refuses a tree past its size limits.
- The other files draw one view each from plain element functions.

Rules, wording and translations that both sidebars need live in `ui/utils/` and `ui/i18n/translate.ts`. A mod loads only its own files by relative path, so nothing reachable from `register.ts` may import a package, React or Node. A message to the Orchestrator waits until the conversation is idle, and may be refused after the user stops a turn. The sidebar therefore acknowledges a worker only once the turn has started, and keeps refused answers for "Send now". A mod always sees the locale `en-US`, so the server sends the language of the machine as `systemLocale`.

State belongs to the project on both hosts: tasks, settings, workers, Inbox and task source live in its `.workstream/`, and a session only looks at them. Claude Code has one server per session, so several servers work on one project at a time. Two consequences:

- Nothing about a project may live only in the memory of a server, worker processes included. See "Worker hosts" below.
- The global `profiles.json` holds the UI language and the template for projects without settings of their own. `mcp-server.mjs` copies it once from Antigravity's data directory, so that such a project shows the same defaults on both hosts. After that each host keeps its own language.

### Worker hosts

In Antigravity the server runs the worker CLIs itself, because it outlives conversations. In Claude Code the server ends with its session, so `HostedWorkerRunner` starts a detached process per worker, `server/workers/worker-host.ts`. The host runs the same `WorkerRunner` code for launch, transcript, handoff and automatic retry, answers the server once the CLI has started, and exits when the CLI has closed.

Processes of one project agree on a worker through its run directory:

- `host.pid` names the host while it lives. The host also carries the worker ID in its arguments, so a PID that the system gave out again after a crash is not mistaken for it.
- A stop sets the record to `interrupted`. The owner of the process looks every 500 ms, sends `SIGTERM`, and `SIGKILL` after 2.5 seconds.
- A message to a running worker writes `release`. The owner ends the CLI without calling the turn interrupted, and saves the last session ID. Only when the old host and CLI are gone does the new host start, so two CLIs never share a worktree.

A restart of the machine ends the workers. Their record then still says `running` until someone stops or resumes them, as in Antigravity.

The runner sets `WORKSTREAM_WORKER_ID` in every worker's environment. A `claude` worker loads the user's plugins, this one included, so with that variable the Claude Code hooks stay silent and the server exits without tools. `mcp-server.mjs` also removes the marks of the Orchestrator's session before workers inherit the environment.
