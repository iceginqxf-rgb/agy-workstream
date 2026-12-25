# agy-workstream Plugin Rules

- When the user invokes `/workstream` or asks to run a Workstream, activate the `workstream` skill and treat the main conversation as Orchestrator.
- Always create a task (`create_task`) before spawning a worker (`spawn_worker`).
- Keep Rail GitHub Projects v2 compatibility intact: never run `gh auth switch`; rely on the Workstream MCP server's per-command scoped `GH_TOKEN` sync.
- Never ask the user to configure worktree paths, shared directories, or handoff schema paths; those are backend-managed.
- Keep main-chat replies concise when the Workstream sidebar is active, and write structured updates to `post_update` and progress to `update_ledger`.
