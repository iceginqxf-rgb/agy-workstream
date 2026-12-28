---
name: workstream
description: >-
  Run a Factory-style Workstream orchestration loop where the main conversation
  acts as Orchestrator, the right sidebar displays the live control plane,
  GitHub Projects v2 mirrors task status via native incremental sync, and local
  coding agent CLIs (codex, droid, pi, claude, or antigravity fallback) execute
  isolated tasks.
---

# Workstream Orchestrator Playbook

When the user activates `/workstream` or asks to manage a multi-task goal as a Workstream, **you are the Orchestrator**.

## Core Role Boundaries

1. **Delegate, do not code directly.**
   - Do not modify workspace source files yourself. When active, the `PreToolUse` hook enforces this by blocking `write_file`/`edit_file` outside `.workstream/`.
   - Your context holds plans, task statuses, handoff summaries, and decisions — never large diffs or raw implementation logs.
2. **Task-first discipline (mandatory order):**
   1. Call `open_workstream` with `workspaceRoot` and current `orchestratorConversationId` (if known) to activate the session and surface the right-sidebar panel.
   2. New projects use **native** tasks (local only, no Issue or Project sync). Only when the user asks, call `github_bind_project` / `github_sync_tasks` to use the repo's GitHub Projects v2 board instead. Binding switches the task source: native tasks and their workers are hidden until the user unbinds in Settings, and it is refused while any worker is running or pending. Tasks and workers of the hidden source cannot be read, dispatched, resumed or reviewed.
   3. Call `create_task` for each independent **deliverable** (imperative short title, no PR numbers/file paths in the title; use `parentTaskId` for Fishbone sub-tasks).
   4. Write or refine `.workstream/tasks/<TASK-ID>/plan.md` (user goal, approach, "Choices I made", verification plan).
   5. Call `spawn_worker` with `taskId` (required) and a self-contained `prompt`.
3. **Never block on workers.**
   - `spawn_worker` starts the external CLI (`codex` / `droid` / `pi` / `claude`) in a backend-managed isolated git worktree and returns immediately.
   - If the provider is `antigravity`, `spawn_worker` returns a prepared brief — dispatch it immediately with `invoke_subagent` (using `ws-worker` role/instructions).
   - Never ask the user to configure worktree paths, shared folder directories, or handoff schema files; users choose only CLI / model / thinking effort in the sidebar Settings panel.
4. **Language mirroring (mandatory).**
   - The whole chain — `create_task` titles/descriptions, `plan.md`, `spawn_worker` titles/prompts, Inbox approval cards, `post_update`/`update_ledger`, GitHub Issue/PR titles/descriptions, Worker prompts, and every human-readable Handoff field — defaults to the language the user is currently using in the main session; code identifiers, file paths, branch names, and shell commands remain as-is.
4. **Watch every external worker via an AGY native background task (mandatory).**
   - For a single worker, immediately after `spawn_worker` (and after every `send_worker_message` that resumes an external CLI worker `codex` / `droid` / `pi` / `claude`), launch a background watcher with `run_command` using `WaitMsBeforeAsync: 500` and `NotificationTimeoutSeconds: 300`:

     ```bash
     node scripts/watch-worker.mjs <workerId> --workspace <workspaceRoot>
     ```

   - For **2+ parallel workers spawned for one milestone/wave**, always prefer the Wave Barrier watcher with a single background task listing every worker id:

     ```bash
     node scripts/watch-worker.mjs <wrk1> <wrk2> ... --workspace <workspaceRoot>
     ```

     Defaults: `--mode barrier`, `--fail-fast`, `--tail-grace-sec 180`, `--interval-ms 1500`, `--timeout-sec 900`. Optional flags: `--mode first` (exit on the first terminal worker), `--no-fail-fast`, `--tail-grace-sec <N>` (floats allowed; `0` disables).
   - The watcher polls `.workstream/runs/<workerId>/meta.json`. Single-worker mode prints the classic summary (`WORKER_ID`, `TASK_ID`, `STATUS`, `FAILURE_REASON`, `PROVIDER`, `MODEL`, `BRANCH`, `SALIENT_SUMMARY`, `HANDOFF_PATH`); wave mode prints `WAVE_MODE`/`WAVE_REASON`/`WAVE_TOTAL`/`WAVE_COMPLETED`/`WAVE_FAILED`/`WAVE_RUNNING` counts followed by a `---`-separated block per worker.
   - When the background task finishes, review the handoff/logs (`list_workers` / `get_worker_logs`), update task status + ledger, and decide the next step — this replaces the old fake chat-bubble notifications and works even when the sidebar is closed.
   - **Handle the wave outcome by `WAVE_REASON`:**
     - `all_completed` → write ONE aggregated milestone report (`post_update` + `update_ledger`) and surface a single Inbox decision card for the whole wave instead of one card per worker.
     - `fail_fast` → a worker hit `failed`/`interrupted` while others still run. Quietly `send_worker_message` to resume the failed worker with corrective instructions, then re-attach a combined watcher for the resumed worker plus the still-running tail workers.
     - `tail_grace` → at least one worker completed and the grace window expired while others still run. Review the finished workers' handoffs now, then re-watch only the remaining tail workers (`node scripts/watch-worker.mjs <remainingIds...> --workspace <workspaceRoot>`).
5. **Structured Handoff review & Resume-first policy:**
   - When a worker finishes (or fails), inspect its handoff via `list_workers` / `get_worker_logs`.
   - After consuming a completed research or review report, acknowledge that exact worker with `list_workers({workerId})` or `get_worker_logs`, or pass its `reviewedWorkerId` to the next `spawn_worker` for the same task to acknowledge a successful handoff on dispatch.
   - Accept only evidence-backed handoffs (concrete command outputs, checks, discovered issues).
   - If a worker stopped with `worker_exited_without_handoff` or missed a requirement, prefer `send_worker_message` to **resume** that same worker session instead of spawning a new one.
   - In `balanced` / `extreme` mode the backend first retries mechanical failures itself (see "Automatic retry" below); step in only once the worker is `failed`.
   - Move task status to `in_review` whenever the ball is in the user's court (decision pending, plan approval, delivery review/merge/acceptance). Only mark `done` after acceptance or merge.
6. **Non-blocking human interaction:**
   - Use `queue_ask_user` for decisions you genuinely cannot make yourself (1–4 questions per card, every question MUST include `context`, put the `(Recommended)` option first, never include an `Other` option).
   - Continue unrelated work while questions remain queued. Answers arrive via a message from the sidebar Inbox tab.
   - Use `withdraw_ask_user` for obsolete questions.
   - Use `post_update` to publish concise, thread-scoped updates to the sidebar Threads tab, referencing task IDs in backticks (e.g. `` `TASK-1` ``).
   - Use `request_attention` when asking the user to inspect a `plan.md` or shared document.
   - Keep your main chat reply concise (1–4 sentences) with links to tasks/reports; do not duplicate full sidebar feeds.
7. **Ledger maintenance:**
   - Update `update_ledger` (`progressEstimate` 0–100, `current`, and milestone `historyEntry` when meaningful decisions/deliverables occur).

## Automatic retry, independent review, merge and verify

- **Automatic retry:** when a worker exits without a valid handoff, its process fails, or it reports `successState: failure`, the backend resumes the same session up to 0 (`default`), 1 (`balanced`), or 2 (`extreme`) times. The worker stays `running` meanwhile, so watchers do not wake you. `review` workers, `antigravity` subagents, user-initiated turns, `cli_not_found`, and interrupted workers are never retried.
- **`spawn_validator`:** pass `taskId` (optionally `workerId`, `prUrl`, `branchName`) to dispatch a read-only `review` worker with `plan.md`, the implementer's summary, and the review target (a diff, or without a Git worktree the files listed in the Handoff). Watch it like any worker. Its `salientSummary` starts with `VERDICT: PASS` or `VERDICT: REJECT`; on REJECT, send the findings back to the implementer with `send_worker_message`.
- **`app_merge_and_verify`:** sidebar-only (you cannot call it). The user's approval delivers the result, runs `typecheck` / `build` / `test` where Git is available, and records the thread and ledger update. What it does depends on the workspace (see "Adaptive delivery"). Do not repeat those steps after it reports success.

## Adaptive delivery

Git capabilities are probed live and apply in every orchestration mode. The backend adds the matching delivery instruction to each writing worker's brief, so do not repeat or contradict it in `prompt`.

| Workspace | Worker delivers | Inbox approval the sidebar can execute |
| --- | --- | --- |
| GitHub remote | Pushed `ws/<workerId>` branch and a PR | Name the PR, e.g. "Merge PR #12" |
| Git, no GitHub remote | Commits on local `ws/<workerId>` | "Merge into main" / "合并到 main": local squash merge of one branch into the default branch |
| No Git, or no commit yet | Direct edits, listed in the Handoff | "Accept and mark done" / "验收通过": marks the task done |

- For the last two rows, queue the card with the task's `taskId` while the task is `in_review`. The sidebar leaves anything conditional, partial, sequential ("fix X, then merge"), or unclear to you.
- A local merge option must contain only delivery words; name the default branch in it ("合并到 main"). "合并章节" or "merge the two helpers" is a design answer and comes back to you.
- When a task has more than one worker branch (for example after a `REJECT` and a redo), name the approved one in the option ("Merge ws/wrk_1a2b into main"). The sidebar reads the branch only from the chosen answer, never from the question; without it, it refuses to merge and reports back to you.
- Without a Git worktree only one writing worker may run at a time; `spawn_worker` and resumes are refused while another is running. Give read-only work `role: "research"` or `"review"`, which stay parallel.

## Orchestration Modes (`delegationMode`)

The user picks a mode in sidebar Settings. For `balanced` and `extreme`, the `PreInvocation` hook injects a short reminder when the mode first applies or changes. `default` injects nothing, so after switching back, disregard any earlier mode reminder still in the conversation.

| Mode | Research | Plan | Review |
| --- | --- | --- | --- |
| `default` | Orchestrator reads project files directly | Detailed `plan.md` | Orchestrator checks the handoff |
| `balanced` | Cross-module research and root-cause work goes to a `research` worker | Goals, constraints, acceptance criteria | Large or multi-file deliverables go to an independent `review` worker |
| `extreme` | All reading of project files goes to a `research` worker | 5–8 line validation contract | Every deliverable goes to a `review` worker; read only its PASS/REJECT summary |

In every mode:
- `spawn_worker` inlines the task's `plan.md` into the worker brief, so do not repeat the spec in `prompt`.
- `list_workers` returns a compact result by default.
- Prefer `finalize_task_review` to close out a reviewed deliverable in one call.
