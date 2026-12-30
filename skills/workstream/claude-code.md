# Workstream in Claude Code

last-verified: 2026-12-30

The playbook in `SKILL.md` applies, except where this page says otherwise. Claude Code draws the sidebar itself, as a pane beside the conversation, and `open_workstream` opens it.

The sidebar is for the user. Its buttons record the user's decisions, so never press them for the user.

## Data

Claude Code and Antigravity work on the same `.workstream/` in the project: tasks, plans, workers, Inbox and documents. Only the settings are separate, in `.workstream/profiles.claude-code.json` here. One host orchestrates at a time, see `take_over_workstream` in `SKILL.md`.

## Start

The host check in `SKILL.md` shows three values. Call `open_workstream` with:

- `workspaceRoot`: the project directory. The result names the project in `state.workspaceRoot`. Use that value on every other Workstream call and for the watcher. From a session worktree it is the main checkout, so `.workstream/` survives the worktree.
- `orchestratorConversationId`: the session. The hooks compare it with the running session, so never invent one.

Run `/harness-workstream:workstream` again after `/clear` or in a forked session, because the session ID changes. Opening a project takes it over from another Claude Code session, but not from Antigravity.

## Watch workers

Replace the `run_command` step. Right after every `spawn_worker`, `spawn_validator` or `send_worker_message` for an external CLI, call the Bash tool with `run_in_background: true`:

```bash
node "<plugin root>/scripts/watch-worker.mjs" <workerId> [moreIds...] --workspace "<workspaceRoot>" --timeout-sec 3600
```

- Do not add `&`, `nohup` or a sleep loop, and do not wait for it. Finish your turn. Claude Code wakes this conversation when the command exits, with the path of its output.
- Exit code 2 means that the time limit passed while a worker still runs. Start the watcher again.
- Workers belong to the project. They keep running when this session or the app closes, and every session of the project sees, stops and resumes the same workers. Only the watcher ends with the session.
- After you reopen or resume a session, call `list_workers`. Review what has finished, and start the watcher again for the workers that still run.

## Worker CLIs

Leave `provider` out to use the user's settings. The default is `claude`, a subagent of this conversation. `antigravity` is the Antigravity CLI here (`agy`), and `codex`, `droid` and `pi` are CLIs as well.

## Native subagent instead of `invoke_subagent`

When `spawn_worker` returns a `nativeSubagentBrief` (provider `claude`), pass that brief unchanged to the Agent tool with `subagent_type: "harness-workstream:ws-worker"`, and with the worker's `model` unless that is `inherit`. It reports back by itself, so it needs no watcher. After `send_worker_message` for such a worker, continue the same agent with `SendMessage`. A native worker of Antigravity cannot be continued here.

## Decisions

Queue decisions for the Inbox as `SKILL.md` describes, and name the open question in your reply with `/workstream-sidebar`, because the pane may be closed.

The user may answer in this conversation instead. Then call `withdraw_ask_user` for that card and carry on with the answer.

Some sessions cannot draw the sidebar: older Claude Code versions, WSL and SSH sessions, `claude -p`, or an organization that turns plugin interfaces off. In other sessions a narrow window only hides the pane: point the user to **Open sidebar** above the prompt, or `/workstream-sidebar`. If the user says that they do not see it, work without it for the rest of the session:

- Ask in this conversation, with `AskUserQuestion` for a choice between options. Do not use `queue_ask_user`, `request_attention` or the `question` field of `finalize_task_review`.
- `app_*` tools belong to the sidebar, so `app_merge_and_verify` is not available. After the user approves a specific merge in this conversation, run it yourself (`gh pr merge` for a PR, or the local squash merge that "Adaptive delivery" describes), check the result, then set the task to `done`. Never merge without that approval.
- Settings such as the default CLI, model and mode live in `.workstream/profiles.claude-code.json`. Change them only when the user asks.

## Guardrail

The `PreToolUse` hook blocks `Write`, `Edit` and `NotebookEdit` outside `.workstream/` for the Orchestrator session. Subagents are not blocked. Do not route around the block with shell commands.
