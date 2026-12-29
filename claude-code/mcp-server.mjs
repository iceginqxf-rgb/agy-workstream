#!/usr/bin/env node
/**
 * Claude Code entry point for the shared MCP server (dist/server/index.js).
 *
 * Claude Code starts one server per session and marks its environment with that
 * session. Workers inherit the server's environment, so the marks are removed
 * here: a claude worker is a session of its own, not part of the Orchestrator's.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const SESSION_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_PLUGIN_DATA',
  'CLAUDE_PLUGIN_ROOT',
  'CLAUDE_PROJECT_DIR',
];

const server = new URL('../dist/server/index.js', import.meta.url);

if (process.env.WORKSTREAM_WORKER_ID) {
  // A claude worker loads this plugin too. It must not get orchestration tools,
  // which would create a second workstream inside its worktree.
  process.exit(0);
}
if (!fs.existsSync(server)) {
  console.error('harness-workstream is not built. Run "pnpm install --frozen-lockfile && pnpm build" in the plugin folder.');
  process.exit(1);
}
// A project without settings of its own shows the template. Each host has a data
// folder, so start from Antigravity's or the same project would show other defaults.
const { HOME, WORKSTREAM_DATA_DIR: dataDir } = process.env;
if (HOME && dataDir) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.copyFileSync(
      path.join(HOME, '.gemini', 'config', 'plugin-data', 'harness-workstream', 'profiles.json'),
      path.join(dataDir, 'profiles.json'),
      fs.constants.COPYFILE_EXCL
    );
  } catch {
    // No Antigravity template, or Claude Code already has one.
  }
}
// Claude prepares sessions ahead of time in a temporary folder, and fills in the manifest's
// value there. The variable of the process itself names the folder the person chose.
if (process.env.CLAUDE_PROJECT_DIR) process.env.WORKSTREAM_PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR;
for (const name of SESSION_VARS) delete process.env[name];
await import(server.href);
// Read once by the server. A worker testing this repository must not inherit it.
delete process.env.WORKSTREAM_PROJECT_DIR;
