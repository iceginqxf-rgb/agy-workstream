# Workstream in Claude Code

last-verified: 2026-12-29

The playbook in `SKILL.md` applies, except where this page says otherwise. In the desktop app the sidebar is the same web page as in Antigravity, and only your call of the `workstream` tool can show it. Elsewhere Claude Code draws a pane of its own, which `open_workstream` opens.

That page is for the user. Its buttons record the user's decisions, so never press them for the user.

## Start

The host check in `SKILL.md` shows three values. Call `open_workstream` with:

- `workspaceRoot`: the project directory. The result names the project in `state.workspaceRoot`. Use that value on every other Workstream call and for the watcher. From a session worktree it is the main checkout, so `.workstream/` survives the worktree.
- `orchestratorConversationId`: the session. The hooks compare it with the running session, so never invent one.

Then, unless the session runs in a terminal or an editor, call `workstream` once with the same `workspaceRoot`. The view appears as a row in the conversation, and its button moves it beside. The row above the prompt and `/workstream-sidebar` send you a request for that call too: make it and reply in one short sentence.

Run `/harness-workstream:workstream` again after `/clear` or in a forked session, because the session ID changes. A project has one Orchestrator at a time: opening it here takes it over from an Antigravity conversation, and the other way round.

## Watch workers

Replace the `run_command` step. Right after every `spawn_worker`, `spawn_validator` or `send_worker_message` for an external CLI, call the Bash tool with `run_in_background: true`:

```bash
node "<plugin root>/scripts/watch-worker.mjs" <workerId> [moreIds...] --workspace "<workspaceRoot>" --timeout-sec 3600
```

- Do not add `&`, `nohup` or a sleep loop, and do not wait for it. Finish your turn. Claude Code wakes this conversation when the command exits, with the path of its output.
- Exit code 2 means that the time limit passed while a worker still runs. Start the watcher again.
- Workers belong to the project. They keep running when this session or the app closes, and every session of the project sees, stops and resumes the same workers. Only the watcher ends with the session.
- After you reopen or resume a session, call `list_workers`. Review what has finished, and start the watcher again for the workers that still run.

## Native subagent instead of `invoke_subagent`

When `spawn_worker` returns a `nativeSubagentBrief` (provider `antigravity`, used when no worker CLI is found), pass that brief unchanged to the Agent tool with `subagent_type: "harness-workstream:ws-worker"`. It reports back by itself, so it needs no watcher.

## Decisions

Queue decisions for the Inbox as `SKILL.md` describes, and name the open question in your reply with `/workstream-sidebar`, because the pane may be closed.

The user may answer in this conversation instead. Then call `withdraw_ask_user` for that card and carry on with the answer.

Some sessions cannot draw the sidebar: older Claude Code versions, WSL and SSH sessions, `claude -p`, or an organization that turns plugin interfaces off. In other sessions a narrow window only hides the pane: point the user to **Open sidebar** above the prompt, or `/workstream-sidebar`. If the user says that they do not see it, work without it for the rest of the session:

- Ask in this conversation, with `AskUserQuestion` for a choice between options. Do not use `queue_ask_user`, `request_attention` or the `question` field of `finalize_task_review`.
- `app_*` tools belong to the sidebar, so `app_merge_and_verify` is not available. After the user approves a specific merge in this conversation, run it yourself (`gh pr merge` for a PR, or the local squash merge that "Adaptive delivery" describes), check the result, then set the task to `done`. Never merge without that approval.
- Settings such as the default CLI, model and mode live in `.workstream/profiles.json`. Change them only when the user asks.

## Guardrail

The `PreToolUse` hook blocks `Write`, `Edit` and `NotebookEdit` outside `.workstream/` for the Orchestrator session. Subagents are not blocked. Do not route around the block with shell commands.
