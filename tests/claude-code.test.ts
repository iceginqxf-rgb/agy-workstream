import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { WorkstreamStore } from '../server/storage.js';
import type { WorkerRunMeta } from '../server/types.js';

const repoRoot = path.resolve(import.meta.dirname, '..');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8'));
const manifest = readJson('.claude-plugin/plugin.json');
const SESSION = 'session-orch';

interface HookHandler { type: string; command: string; args: string[]; timeout: number }
const hooks: Record<string, Array<{ matcher?: string; hooks: HookHandler[] }>> = readJson(manifest.hooks).hooks;

function setup(t: TestContext) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-claude-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const project = path.join(tmp, 'project');
  const dataDir = path.join(tmp, 'data');
  const home = path.join(tmp, 'home');
  for (const dir of [project, home]) fs.mkdirSync(dir);
  // Drop marks inherited from a session or worker that runs this suite.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(CLAUDE|WORKSTREAM_|PLUGIN_)/.test(key))
  ) as Record<string, string>;
  Object.assign(env, {
    HOME: home,
    CLAUDE_PLUGIN_ROOT: repoRoot,
    CLAUDE_PLUGIN_DATA: dataDir,
    CLAUDE_PROJECT_DIR: project,
  });
  return { tmp, project, dataDir, home, env };
}

/** Resolves the placeholders that Claude Code substitutes in a plugin's configuration. */
const expand = (value: string, env: Record<string, string>) =>
  value.replace(/\$\{(CLAUDE_\w+)\}/g, (_, name: string) => {
    assert.ok(env[name], `Unknown placeholder ${name}`);
    return env[name];
  });

function activate(project: string, dataDir: string) {
  const store = new WorkstreamStore({ workspaceRoot: project, pluginDataDir: dataDir });
  store.initializeProject();
  store.saveState({ active: true, orchestratorConversationId: SESSION });
  return store;
}

/** Runs the handler that hooks.json registers, the way Claude Code would. */
function fire(env: Record<string, string>, event: string, payload: Record<string, unknown> = {}) {
  const entry = hooks[event].find(({ matcher }) => !matcher || new RegExp(`^(${matcher})$`).test(String(payload.tool_name)));
  assert.ok(entry, `No ${event} hook for ${payload.tool_name}`);
  const [handler] = entry.hooks;
  const result = spawnSync(handler.command, handler.args.map((arg) => expand(arg, env)), {
    input: JSON.stringify({ session_id: SESSION, cwd: env.CLAUDE_PROJECT_DIR, hook_event_name: event, ...payload }),
    encoding: 'utf8',
    env,
    timeout: 20_000,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function writeWorker(project: string, status: string) {
  const dir = path.join(project, '.workstream', 'runs', 'wrk_a');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ workerId: 'wrk_a', taskId: 'TASK-1', status }));
}

describe('Claude Code plugin files', () => {
  it('shares the name and version of the Antigravity plugin', () => {
    const antigravity = readJson('plugin.json');
    assert.equal(manifest.name, antigravity.name);
    assert.equal(manifest.version, antigravity.version);
    const marketplace = readJson('.claude-plugin/marketplace.json');
    assert.deepEqual(marketplace.plugins.map((p: { name: string; source: string }) => [p.name, p.source]), [[manifest.name, './']]);
  });

  it('keeps each host away from the other host\'s configuration', () => {
    // Claude Code scans these by default, and a root .mcp.json would also load in sessions on this repository.
    for (const file of ['.mcp.json', 'hooks/hooks.json']) assert.equal(fs.existsSync(path.join(repoRoot, file)), false, file);
    for (const file of ['plugin.json', 'hooks.json', 'mcp_config.json']) {
      assert.doesNotMatch(fs.readFileSync(path.join(repoRoot, file), 'utf8'), /claude-code\/|CLAUDE_/, file);
    }
  });
});

describe('Claude Code hooks', () => {
  const edit = (tool: string, file: string) => ({
    tool_name: tool,
    tool_input: { [tool === 'NotebookEdit' ? 'notebook_path' : 'file_path']: file },
  });

  it('stays silent in sessions that run no workstream', (t) => {
    const { project, env } = setup(t);
    for (const [event, payload] of [
      ['SessionStart', { source: 'startup' }],
      ['UserPromptSubmit', { prompt: 'hi' }],
      ['PreToolUse', edit('Write', path.join(project, 'a.ts'))],
      ['Stop', { stop_hook_active: false }],
    ] as const) assert.deepEqual(fire(env, event, payload), {}, event);
  });

  it('denies Orchestrator edits to source files with every edit tool', (t) => {
    const { project, dataDir, env } = setup(t);
    activate(project, dataDir);
    for (const tool of ['Write', 'Edit', 'NotebookEdit']) {
      const { hookSpecificOutput: output } = fire(env, 'PreToolUse', edit(tool, path.join(project, 'src/a.ts')));
      assert.equal(output.hookEventName, 'PreToolUse');
      assert.equal(output.permissionDecision, 'deny', tool);
      assert.match(output.permissionDecisionReason, /spawn_worker/);
    }
    assert.deepEqual(fire(env, 'PreToolUse', edit('Write', path.join(project, '.workstream/tasks/TASK-1/plan.md'))), {});
  });

  it('does not guard subagents, other sessions or claude workers', (t) => {
    const { project, dataDir, env } = setup(t);
    activate(project, dataDir);
    writeWorker(project, 'failed');
    const source = edit('Write', path.join(project, 'src/a.ts'));
    assert.deepEqual(fire(env, 'PreToolUse', { ...source, agent_id: 'agent-1' }), {});
    assert.deepEqual(fire(env, 'PreToolUse', { ...source, session_id: 'other' }), {});
    const worker = { ...env, WORKSTREAM_WORKER_ID: 'wrk_a' };
    assert.deepEqual(fire(worker, 'PreToolUse', source), {});
    assert.deepEqual(fire(worker, 'Stop', { stop_hook_active: false }), {});
    fire(worker, 'SessionStart', { source: 'startup' });
    assert.equal(fs.existsSync(path.join(dataDir, 'active-context.json')), false);
  });

  it('continues the turn once for a finished worker that nobody reviewed', (t) => {
    const { project, dataDir, env } = setup(t);
    activate(project, dataDir);
    writeWorker(project, 'running');
    assert.deepEqual(fire(env, 'Stop', { stop_hook_active: false }), {});
    writeWorker(project, 'completed');
    const result = fire(env, 'Stop', { stop_hook_active: false });
    assert.equal(result.decision, 'block');
    assert.match(result.reason, /wrk_a \(TASK-1: completed\)/);
    assert.deepEqual(fire(env, 'Stop', { stop_hook_active: true }), {});
    assert.deepEqual(fire(env, 'Stop'), {});
  });

  it('records the project and adds the mode reminder to the next prompt', (t) => {
    const { tmp, project, dataDir, env } = setup(t);
    const store = activate(project, dataDir);
    store.updateProfiles({ delegationMode: 'balanced' });
    // cwd follows Claude, for example into a session worktree.
    const cwd = path.join(tmp, 'elsewhere');
    fs.mkdirSync(cwd);
    assert.deepEqual(fire(env, 'SessionStart', { source: 'startup', cwd }), {});
    const context = JSON.parse(fs.readFileSync(path.join(dataDir, 'active-context.json'), 'utf8'));
    assert.deepEqual([context.workspaceRoot, context.conversationId], [project, SESSION]);

    const { hookSpecificOutput: output } = fire(env, 'UserPromptSubmit', { prompt: 'go', cwd });
    assert.equal(output.hookEventName, 'UserPromptSubmit');
    assert.match(output.additionalContext, /^Workstream Orchestration Mode: balanced\./);
    assert.deepEqual(fire(env, 'UserPromptSubmit', { prompt: 'again', cwd }), {});
  });

  it('fails open on input it cannot read', (t) => {
    const { env } = setup(t);
    for (const input of ['', 'not json', '[]', '{"hook_event_name":"Unknown"}']) {
      const result = spawnSync('node', [path.join(repoRoot, 'claude-code/hook.mjs')], { input, encoding: 'utf8', env });
      assert.deepEqual([result.status, result.stdout], [0, '{}'], input);
    }
  });
});

const built = fs.existsSync(path.join(repoRoot, 'dist/server/index.js'));
describe('Claude Code MCP server', { skip: built ? false : 'run pnpm build:server first' }, () => {
  const config = manifest.mcpServers.workstream as { command: string; args: string[]; env: Record<string, string> };
  const launch = (env: Record<string, string>) => ({
    command: config.command,
    args: config.args.map((arg) => expand(arg, env)),
    env: { ...env, ...Object.fromEntries(Object.entries(config.env).map(([key, value]) => [key, expand(value, env)])) },
  });

  it('binds the session project, and runs a claude worker outside the session', async (t) => {
    const { tmp, project, home, env } = setup(t);
    const worktree = path.join(tmp, 'session-worktree');
    fs.mkdirSync(worktree);
    const bin = path.join(home, '.local', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    // Stands in for the claude CLI: records its environment and exits without a handoff.
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\n[ "$1" = "-p" ] && env > "$HOME/worker-env"\nexit 0\n', { mode: 0o755 });
    const spec = launch({
      ...env,
      CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_USE_BEDROCK: '0',
    });
    const client = new Client({ name: 'claude-code', version: '0.0.0' }, { capabilities: { roots: {} } });
    client.setRequestHandler(ListRootsRequestSchema, () => ({ roots: [{ uri: pathToFileURL(worktree).href }] }));
    await client.connect(new StdioClientTransport({ ...spec, cwd: worktree }));
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      assert.notEqual(res.isError, true, JSON.stringify(res.content));
      return res.structuredContent;
    };

    try {
      await call('open_workstream', { workspaceRoot: project, orchestratorConversationId: SESSION });
      // Without a workspaceRoot, tools must not fall back to the session worktree.
      const { task } = await call('create_task', { title: 'Try a worker' }) as unknown as { task: { id: string } };
      assert.ok(fs.existsSync(path.join(project, '.workstream/tasks', task.id, 'task.json')));
      assert.equal(fs.existsSync(path.join(worktree, '.workstream')), false);

      const { worker } = await call('spawn_worker', {
        taskId: task.id, title: 'Try', prompt: 'Report the environment.', provider: 'claude', model: 'sonnet', role: 'research',
      }) as unknown as { worker: WorkerRunMeta };
      const watch = spawnSync('node', [path.join(repoRoot, 'scripts/watch-worker.mjs'), worker.workerId,
        '--workspace', project, '--interval-ms', '50', '--timeout-sec', '20'], { encoding: 'utf8' });
      assert.equal(watch.status, 0, watch.stdout + watch.stderr);
      assert.match(watch.stdout, /STATUS=failed\nFAILURE_REASON=worker_exited_without_handoff/);

      const seen = Object.fromEntries(fs.readFileSync(path.join(home, 'worker-env'), 'utf8').split('\n').map((line) => line.split(/=(.*)/s)));
      assert.equal(seen.WORKSTREAM_WORKER_ID, worker.workerId);
      assert.equal(seen.CLAUDE_CODE_USE_BEDROCK, '0');
      for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_PROJECT_DIR', 'WORKSTREAM_PROJECT_DIR']) {
        assert.equal(name in seen, false, name);
      }
    } finally {
      await client.close();
    }
  });

  it('offers no orchestration tools inside a claude worker', (t) => {
    const { env } = setup(t);
    const { command, args, env: serverEnv } = launch(env);
    const result = spawnSync(command, args, { env: { ...serverEnv, WORKSTREAM_WORKER_ID: 'wrk_a' }, encoding: 'utf8', timeout: 20_000 });
    assert.deepEqual([result.status, result.stdout], [0, '']);
  });
});
