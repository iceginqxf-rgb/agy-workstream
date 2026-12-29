import assert from 'node:assert/strict';
import { execFile, spawn as spawnChild, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { projectRoot } from '../server/project-root.js';
import { WorkstreamStore } from '../server/storage.js';
import type { WorkerRunMeta } from '../server/types.js';

const repoRoot = path.resolve(import.meta.dirname, '..');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8'));
const manifest = readJson('.claude-plugin/plugin.json');
const SESSION = 'session-orch';
const needsBuild = fs.existsSync(path.join(repoRoot, 'dist/server/index.js')) ? false : 'run pnpm build:server first';

interface HookHandler { type: string; command: string; args: string[]; timeout: number }
const hooks: Record<string, Array<{ matcher?: string; hooks: HookHandler[] }>> = readJson(manifest.hooks).hooks;

function setup(t: TestContext) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-claude-')));
  // What still writes there must end first. If the removal throws, later cleanup does not run.
  const stops: Array<() => Promise<unknown>> = [];
  t.after(async () => {
    await Promise.all(stops.map((stop) => stop()));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
  });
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
  return { tmp, project, dataDir, home, env, stops };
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

/** The project as a repository with one commit, and a session worktree of it elsewhere. */
function addWorktree(tmp: string, project: string) {
  const git = (...args: string[]) => {
    const result = spawnSync('git', ['-C', project, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  fs.mkdirSync(path.join(project, 'src'));
  fs.writeFileSync(path.join(project, 'src/a.ts'), '');
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'init');
  const worktree = path.join(tmp, 'session-worktree');
  git('worktree', 'add', '-q', '-b', 'session', worktree);
  return worktree;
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

describe('Claude Code project', () => {
  it('takes a session worktree for its main checkout, folder by folder', (t) => {
    const { tmp, project } = setup(t);
    const worktree = addWorktree(tmp, project);
    fs.mkdirSync(path.join(worktree, 'only-here'));
    assert.deepEqual(
      [project, path.join(project, 'src'), worktree, path.join(worktree, 'src'), path.join(worktree, 'only-here'), tmp].map(projectRoot),
      [project, path.join(project, 'src'), project, path.join(project, 'src'), project, tmp]
    );
  });

  it('keeps a worktree that has a workstream of its own, but not a copied one', (t) => {
    const { tmp, project, dataDir } = setup(t);
    const worktree = addWorktree(tmp, project);
    activate(project, dataDir);
    fs.cpSync(path.join(project, '.workstream'), path.join(worktree, '.workstream'), { recursive: true });
    assert.equal(projectRoot(worktree), project);
    activate(worktree, dataDir);
    assert.equal(projectRoot(worktree), worktree);
  });

  it('leaves a submodule alone', (t) => {
    const { tmp } = setup(t);
    const module = path.join(tmp, 'module');
    fs.mkdirSync(module);
    fs.writeFileSync(path.join(module, '.git'), 'gitdir: ../.git/modules/module\n');
    assert.equal(projectRoot(module), module);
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

  it('follows the project from a session worktree, and guards the worktree too', { skip: needsBuild }, (t) => {
    const { tmp, project, dataDir, env } = setup(t);
    const worktree = addWorktree(tmp, project);
    activate(project, dataDir);
    // Desktop names the main checkout as the project, `claude --worktree` the worktree.
    for (const CLAUDE_PROJECT_DIR of [project, worktree]) {
      const session = { ...env, CLAUDE_PROJECT_DIR };
      fs.rmSync(path.join(dataDir, 'active-context.json'), { force: true });
      fire(session, 'SessionStart', { source: 'startup', cwd: worktree });
      const context = JSON.parse(fs.readFileSync(path.join(dataDir, 'active-context.json'), 'utf8'));
      assert.equal(context.workspaceRoot, project);
      for (const root of [project, worktree]) {
        const { hookSpecificOutput: output } = fire(session, 'PreToolUse', { ...edit('Edit', path.join(root, 'src/a.ts')), cwd: worktree });
        assert.equal(output?.permissionDecision, 'deny', `${root} from ${CLAUDE_PROJECT_DIR}`);
      }
      assert.deepEqual(fire(session, 'PreToolUse', { ...edit('Write', path.join(tmp, 'notes.md')), cwd: worktree }), {});
    }
  });

  it('fails open on input it cannot read', (t) => {
    const { env } = setup(t);
    for (const input of ['', 'not json', '[]', '{"hook_event_name":"Unknown"}']) {
      const result = spawnSync('node', [path.join(repoRoot, 'claude-code/hook.mjs')], { input, encoding: 'utf8', env });
      assert.deepEqual([result.status, result.stdout], [0, '{}'], input);
    }
  });
});

describe('Claude Code MCP server', { skip: needsBuild }, () => {
  const config = manifest.mcpServers.workstream as { command: string; args: string[]; env: Record<string, string> };
  const launch = (env: Record<string, string>) => ({
    command: config.command,
    args: config.args.map((arg) => expand(arg, env)),
    env: { ...env, ...Object.fromEntries(Object.entries(config.env).map(([key, value]) => [key, expand(value, env)])) },
  });

  /** One Claude Code session: a server of its own, in a data folder that all sessions share. */
  async function session(t: TestContext, env: Record<string, string>, project: string, capabilities = {}) {
    const client = new Client({ name: 'claude-code', version: '0.0.0' }, { capabilities });
    await client.connect(new StdioClientTransport({ ...launch({ ...env, CLAUDE_PROJECT_DIR: project }), cwd: env.HOME }));
    t.after(() => client.close());
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args });
      assert.notEqual(res.isError, true, JSON.stringify(res.content));
      return res.structuredContent as any;
    };
    const titles = async () => (await call('app_get_snapshot')).tasks.map((task: { title: string }) => task.title);
    return { client, call, titles, tools: async () => (await client.listTools()).tools, close: () => client.close() };
  }

  it('keeps sessions in different projects apart', async (t) => {
    const { tmp, project, env } = setup(t);
    const other = path.join(tmp, 'other');
    fs.mkdirSync(other);
    const a = await session(t, env, project);
    const b = await session(t, env, other);
    await a.call('open_workstream', { workspaceRoot: project, orchestratorConversationId: 'a' });
    await b.call('open_workstream', { workspaceRoot: other, orchestratorConversationId: 'b' });
    // Now the shared active-context.json names b's project.
    await a.call('create_task', { title: 'For a' });
    await b.call('create_task', { title: 'For b' });
    await a.call('create_task', { title: 'Also for a', workspaceRoot: project });
    await b.call('create_task', { title: 'Also for b' });
    await a.call('app_update_worker_profile', { delegationMode: 'extreme', workspaceRoot: project });

    assert.deepEqual((await a.titles()).sort(), ['Also for a', 'For a']);
    assert.deepEqual((await b.titles()).sort(), ['Also for b', 'For b']);
    const [ofA, ofB] = [await a.call('app_get_snapshot'), await b.call('app_get_snapshot')];
    assert.deepEqual([ofA.state.workspaceRoot, ofB.state.workspaceRoot], [project, other]);
    assert.deepEqual([ofA.profiles.delegationMode, ofB.profiles.delegationMode], ['extreme', 'default']);
    assert.equal(ofB.requiresProjectConfirmation, undefined, 'The project is certain, so Settings is open');
  });

  it('offers the page as an MCP App on trial, apart from open_workstream', async (t) => {
    const { project, dataDir, env } = setup(t);
    activate(project, dataDir);
    const { client, call, tools } = await session(t, { ...env, LC_ALL: 'zh_CN.UTF-8' }, project);
    const listed = await tools();
    const { resourceUri } = listed.find(({ name }) => name === 'workstream')!._meta!.ui as { resourceUri: string };
    assert.equal(listed.find(({ name }) => name === 'open_workstream')!._meta?.ui, undefined);
    assert.equal((await call('workstream')).state.workspaceRoot, project);
    const [content] = (await client.readResource({ uri: resourceUri })).contents as { text: string }[];
    assert.match(content.text, /<html data-host="claude" data-locale="zh/);
    assert.doesNotMatch(content.text, /<html [^>]*data-page=/, 'Not the page of the Browser pane');
  });

  it('serves the page to this machine only, in its language, for the project of the session', async (t) => {
    const { tmp, project, dataDir, env } = setup(t);
    activate(project, dataDir);
    const { call, tools, close } = await session(t, { ...env, LC_ALL: 'zh_CN.UTF-8' }, project);
    // As an MCP App the page would lose its data once Claude has refused some of its calls.
    assert.equal((await tools()).find(({ name }) => name === 'open_workstream')!._meta?.ui, undefined);

    const { url } = await call('app_open_page');
    assert.equal((await call('app_open_page')).url, url);
    const { origin, hash } = new URL(url);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/#[\w-]{43}$/);
    const page = await fetch(origin);
    assert.match(page.headers.get('content-security-policy')!, /default-src 'none'.*frame-ancestors 'none'/);
    const html = await page.text();
    assert.match(html, /<html data-host="claude" data-page="local" data-locale="[\w-]+" /);
    assert.ok(!html.includes(hash.slice(1)), 'The page is public, its token is not');

    const post = async (where: string, body: unknown, headers: Record<string, string> = {}) => {
      const res = await fetch(origin + where, {
        method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${hash.slice(1)}`, ...headers }, body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() as any };
    };
    const snapshot = { name: 'app_get_snapshot', arguments: {} };
    const { status, body } = await post('/tool', snapshot);
    assert.deepEqual([status, body.structuredContent.state.workspaceRoot], [200, project]);
    assert.equal((await post('/tool', { name: 'app_interrupt_worker', arguments: {} })).body.isError, true);
    for (const headers of <Record<string, string>[]>[{ Authorization: '' }, { Authorization: 'Bearer x' }, { Origin: 'http://evil.example' }]) {
      assert.equal((await post('/tool', snapshot, headers)).status, 403, JSON.stringify(headers));
    }
    // fetch() does not let a caller choose Host, which is what DNS rebinding changes.
    const { port } = new URL(origin);
    const rebound = await new Promise<number>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, headers: { Host: `evil.example:${port}` } }, (res) => resolve(res.resume().statusCode!)).on('error', reject);
    });
    assert.equal(rebound, 403);
    assert.equal((await post('/tool', { name: 'spawn_worker', arguments: {} })).status, 500, 'Only sidebar tools');

    fs.writeFileSync(path.join(project, 'plan.md'), '# Plan');
    fs.writeFileSync(path.join(tmp, 'secret'), 'no');
    fs.symlinkSync(path.join(tmp, 'secret'), path.join(project, 'link'));
    assert.deepEqual((await post('/file', { path: path.join(project, 'plan.md') })).body, { text: '# Plan' });
    for (const file of ['link', '../secret']) {
      assert.match((await post('/file', { path: `${project}/${file}` })).body.error, /outside this project/);
    }

    // A page keeps six connections at most, so no message may hold one until its turn starts.
    const said: string[] = [];
    for (const n of [1, 2, 3, 4, 5, 6, 7]) said.push((await post('/message', { text: `Ship ${n}`, from: 'user' })).body.id);
    const { messages } = await call('app_take_page_messages');
    assert.deepEqual(messages, said.map((id, i) => ({ id, text: `Ship ${i + 1}`, from: 'user' })));
    assert.deepEqual((await call('app_take_page_messages')).messages, []);
    const outcomes = async () => (await post('/outcomes', { ids: said })).body.outcomes;
    assert.deepEqual(await outcomes(), []);
    await call('app_settle_page_message', { id: said[0], refused: null });
    await call('app_settle_page_message', { id: said[1], refused: 'Stopped' });
    assert.deepEqual(await outcomes(), [{ id: said[0], refused: null }, { id: said[1], refused: 'Stopped' }]);

    await close();
    await assert.rejects(fetch(origin), 'The page ends with the session');
  });

  it('shows a new session the project as another session left it', async (t) => {
    const { project, env } = setup(t);
    const first = await session(t, env, project);
    await first.call('open_workstream', { workspaceRoot: project, orchestratorConversationId: 'first' });
    await first.call('create_task', { title: 'Shared' });
    await first.call('app_update_worker_profile', { delegationMode: 'balanced', workspaceRoot: project });

    const second = await session(t, env, project);
    const [seen, own] = [await second.call('app_get_snapshot'), await first.call('app_get_snapshot')];
    for (const key of ['state', 'tasks', 'workers', 'pendingQuestions', 'profiles']) assert.deepEqual(seen[key], own[key], key);
    assert.equal(seen.state.orchestratorConversationId, 'first', 'Looking does not take the project over');
    await second.call('create_task', { title: 'From the second' });
    assert.deepEqual((await first.titles()).sort(), ['From the second', 'Shared']);
  });

  it('shows the project that the session opened, when its own folder is gone', async (t) => {
    const { tmp, project, dataDir, env } = setup(t);
    activate(project, dataDir);
    for (const open of ['open_workstream', 'workstream']) {
      const { call, titles } = await session(t, env, path.join(tmp, 'gone'));
      const { url } = await call('app_open_page');
      const onPage = async () => {
        const { origin, hash } = new URL(url);
        const res = await fetch(`${origin}/tool`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin, authorization: `Bearer ${hash.slice(1)}` },
          body: JSON.stringify({ name: 'app_get_snapshot', arguments: {} }),
        });
        return (await res.json()).structuredContent.state.workspaceRoot;
      };
      assert.equal(await onPage(), '');
      assert.equal((await call(open, { workspaceRoot: project })).state.workspaceRoot, project);
      assert.equal(await onPage(), project, 'The open page follows');
      assert.equal((await call('workstream')).state.workspaceRoot, project);
      await call('create_task', { title: open });
      assert.ok((await titles()).includes(open));
    }
  });

  it('draws the card that connects a project', { skip: process.env.CHROME_BIN ? false : 'set CHROME_BIN' }, async (t) => {
    const { tmp, env } = setup(t);
    const { call } = await session(t, { ...env, LC_ALL: 'en_US.UTF-8' }, path.join(tmp, 'gone'));
    const { url } = await call('app_open_page');
    const { stdout } = await promisify(execFile)(process.env.CHROME_BIN!, ['--headless=new', '--no-first-run', '--disable-background-networking',
      `--user-data-dir=${path.join(tmp, 'chrome')}`, '--virtual-time-budget=5000', '--dump-dom', url], { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
    // Only the drawn page. The script holds the same words.
    const drawn = stdout.replace(/<script[\s\S]*?<\/script>/g, '').replace(/[\s\S]*<body/, '<body');
    assert.match(drawn, /<div class="ws-card"><div class="ws-card-title">\s*Connect/);
  });

  it('takes the project from its process, not from the spare session that Claude prepared', async (t) => {
    const { tmp, project, env } = setup(t);
    const { command, args, env: launched } = launch(env);
    const client = new Client({ name: 'claude-code', version: '0.0.0' }, { capabilities: {} });
    await client.connect(new StdioClientTransport({
      command, args, cwd: env.HOME, env: { ...launched, WORKSTREAM_PROJECT_DIR: path.join(tmp, 'spare') },
    }));
    t.after(() => client.close());
    const { structuredContent } = await client.callTool({ name: 'app_get_snapshot', arguments: {} }) as any;
    assert.equal(structuredContent.state.workspaceRoot, project);
  });

  it('uses the main checkout from a session worktree, whatever root it is given', async (t) => {
    const { tmp, project, env } = setup(t);
    const worktree = addWorktree(tmp, project);
    const { call } = await session(t, env, worktree);
    const opened = await call('open_workstream', { workspaceRoot: worktree, orchestratorConversationId: SESSION });
    assert.equal(opened.state.workspaceRoot, project);
    await call('create_task', { title: 'One', workspaceRoot: worktree });
    await call('create_task', { title: 'Two' });
    await call('app_update_worker_profile', { delegationMode: 'balanced', workspaceRoot: worktree });
    assert.equal((await call('app_init_workstream', { workspaceRoot: worktree })).tasks.length, 2);
    assert.ok(fs.existsSync(path.join(project, '.workstream/profiles.json')));
    assert.equal(fs.existsSync(path.join(worktree, '.workstream')), false);
  });

  it('shows no project rather than that of another session', async (t) => {
    const { tmp, project, dataDir, env } = setup(t);
    activate(project, dataDir);
    const gone = path.join(tmp, 'gone');
    for (const capabilities of [{}, { roots: {} }]) {
      const { call } = await session(t, env, gone, capabilities);
      await (await session(t, env, project)).call('open_workstream', { workspaceRoot: project });
      for (const tool of ['app_get_snapshot', 'open_workstream']) assert.equal((await call(tool)).state.workspaceRoot, '');
      assert.equal((await call('app_get_snapshot', { acceptActiveContextAfter: '2000-01-01T00:00:00Z' })).state.workspaceRoot, '');
      await assert.rejects(call('create_task', { title: 'Lost' }), /No workstream project resolved/);
    }
  });

  it('starts from the Antigravity template, then keeps a language of its own', async (t) => {
    const { project, dataDir, home, env } = setup(t);
    const folder = path.join(home, '.gemini/config/plugin-data/harness-workstream');
    fs.mkdirSync(folder, { recursive: true });
    const template = path.join(folder, 'profiles.json');
    fs.writeFileSync(template, JSON.stringify({ delegationMode: 'balanced', uiLanguage: 'zh-CN' }));
    const before = fs.readFileSync(template, 'utf8');
    const profiles = async () => {
      const { call } = await session(t, env, project);
      const { profiles: seen } = await call('app_get_snapshot');
      await call('app_update_worker_profile', { uiLanguage: 'en' });
      return [seen.delegationMode, seen.uiLanguage];
    };
    assert.deepEqual(await profiles(), ['balanced', 'zh-CN']);
    assert.deepEqual(await profiles(), ['balanced', 'en']);
    assert.equal(fs.readFileSync(template, 'utf8'), before);
    assert.ok(fs.existsSync(path.join(dataDir, 'profiles.json')));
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

  describe('workers', () => {
    const alive = (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    async function until(what: string, done: () => boolean) {
      for (const end = Date.now() + 15_000; !done(); await new Promise((resolve) => setTimeout(resolve, 50))) {
        assert.ok(Date.now() < end, `Timed out: ${what}`);
      }
    }

    /**
     * A project with a stand-in for the claude CLI. It names its session and works until the test
     * writes `finish`. Then it leaves a handoff, or on `finish` = "empty" just ends, once.
     */
    function workerProject(t: TestContext) {
      const context = setup(t);
      const { project, dataDir, home, env } = context;
      const runs = path.join(home, 'runs.jsonl');
      const bin = path.join(home, '.local', 'bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] !== '-p') process.exit(0);
const id = process.env.WORKSTREAM_WORKER_ID;
fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify({ pid: process.pid, resumed: args[args.indexOf('--resume') + 1] === 'cli-1', message: args.at(-1) }) + '\\n');
console.log(JSON.stringify({ type: 'system', session_id: 'cli-1' }));
setInterval(() => {
  const finish = ${JSON.stringify(path.join(home, 'finish'))};
  if (!fs.existsSync(finish)) return;
  const how = fs.readFileSync(finish, 'utf8');
  if (how === 'empty') fs.writeFileSync(finish, 'done');
  else fs.writeFileSync(${JSON.stringify(path.join(project, '.workstream/handoffs'))} + '/' + id + '.json', JSON.stringify({
    workerId: id, taskId: 'TASK-1', successState: 'success', returnToOrchestrator: true,
    handoff: {
      whatWasImplemented: 'Finished the whole job after the session that started it had been closed.', whatWasLeftUndone: '',
      verification: { commandsRun: [] }, discoveredIssues: [], salientSummary: 'The long job is done.',
    },
  }));
  process.exit(0);
}, 20);
`, { mode: 0o755 });
      const store = new WorkstreamStore({ workspaceRoot: project, pluginDataDir: dataDir });
      const started = () => (fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
      const finish = (how = 'done') => fs.writeFileSync(path.join(home, 'finish'), how);
      t.after(() => {
        for (const { pid } of started()) if (alive(pid)) process.kill(pid, 'SIGKILL');
      });

      const spawn = async () => {
        const first = await session(t, env, project);
        await first.call('open_workstream', { workspaceRoot: project, orchestratorConversationId: SESSION });
        await first.call('create_task', { title: 'Long job' });
        const { worker } = await first.call('spawn_worker', { taskId: 'TASK-1', title: 'Work', prompt: 'Do the long job.', provider: 'claude', model: 'sonnet', role: 'research' });
        const id: string = worker.workerId;
        const meta = () => store.readWorkerMeta(id)!;
        await until('the CLI names its session', () => meta().sessionId === 'cli-1');
        return { first, id, meta, hostFile: path.join(store.workerRunDir(id), 'host.pid') };
      };
      return { ...context, store, started, finish, spawn };
    }

    it('run on after their session has closed, and hand their work over', async (t) => {
      const { project, env, store, started, finish, spawn } = workerProject(t);
      const { first, id, meta, hostFile } = await spawn();
      await first.close();
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(alive(started()[0].pid), true);
      assert.equal(meta().status, 'running');

      finish();
      const watch = spawnSync('node', [path.join(repoRoot, 'scripts/watch-worker.mjs'), id,
        '--workspace', project, '--interval-ms', '50', '--timeout-sec', '20'], { encoding: 'utf8' });
      assert.match(watch.stdout, /STATUS=completed/, watch.stdout + watch.stderr);
      await until('the host ends', () => !fs.existsSync(hostFile));
      assert.equal(store.readTask('TASK-1')?.status, 'in_review');

      const { workers, handoffs } = await (await session(t, env, project)).call('list_workers', { workerId: id });
      assert.equal(workers[0].latestActivity, 'The long job is done.');
      assert.match(handoffs[id].handoff.whatWasImplemented, /after the session/);
    });

    const chrome = process.env.CHROME_BIN;
    it('close the loop with the Orchestrator through the page, open or closed', { skip: chrome ? false : 'set CHROME_BIN' }, async (t) => {
      const { tmp, project, env, stops, store, finish, spawn } = workerProject(t);
      // The real page, with a stand-in for the person who presses what is on it.
      const html = fs.readFileSync(path.join(repoRoot, 'dist/ui/index.html'), 'utf8');
      const person = (reports: boolean) => `<script>
        let reported = false;
        setInterval(() => {
          const press = (selector, text = '') => [...document.querySelectorAll(selector)].find((el) => el.textContent.includes(text))?.click();
          if (document.querySelector('.ws-inbox-batch-bar')) return press('.ws-inbox-batch-bar-send');
          if (document.querySelector('.ws-decision-confirm')) return press('.ws-decision-confirm');
          if (!${reports}) return press('.ws-dtab', 'Inbox');
          if (reported) return;
          reported = Boolean(document.querySelector('.ws-agent-menu'));
          if (reported) press('.ws-popover-item', 'Report to');
          else if (document.querySelector('.ws-dtab.active').textContent.includes('Agents')) press('main .ws-icon-btn');
          else press('.ws-dtab', 'Agents');
        }, 200);
      </script>`;
      env.WORKSTREAM_UI_HTML = path.join(tmp, 'page.html');
      const serve = (reports: boolean) => fs.writeFileSync(env.WORKSTREAM_UI_HTML!, html.replace(/<\/body>\s*<\/html>\s*$/, () => `${person(reports)}</body></html>`));
      env.LC_ALL = 'en_US.UTF-8';

      const { first, id, meta } = await spawn();
      await first.call('app_update_worker_profile', { uiLanguage: 'en' });
      await first.call('queue_ask_user', { taskId: 'TASK-1', questions: [{ header: 'Scope', question: 'How much?', context: 'Either works.', options: ['Small', 'Large'] }] });

      // Claude Code, as far as the sidebar mod uses it.
      const turns: Array<{ text: string; asUser?: boolean }> = [];
      let busy = true;
      const { register } = await import('../claude-code/sidebar/register');
      const mod: Record<string, (...args: any[]) => any> = {};
      register((event: string, match: any, run?: any) => {
        mod[event] = run ?? match;
        return { catch: () => {} };
      });
      let url = '';
      let settleFailures = 2;
      const $ = {
        env: { get: async () => undefined }, command: { register: async () => {} }, session: { surfaces: async () => ['desktop'] },
        clock: { every: (ms: number, beat: () => void) => { const timer = setInterval(beat, ms / 10); t.after(() => clearInterval(timer)); }, now: async () => Date.now() },
        mcp: { call: async (server: string, name: string, args: Record<string, unknown>) => {
          if (name === 'app_settle_page_message' && settleFailures-- > 0) throw new Error('Busy');
          if (server !== 'Claude Browser') return first.client.callTool({ name, arguments: args });
          if (name === 'preview_start') url = String(args.url);
          return { content: [{ type: 'text', text: '{"browserOpen":false,"tabs":[]}' }] };
        } },
        prompt: { submit: async (input: { text: string; asUser?: boolean }) => {
          if (busy) return { drop: 'The person stopped the turn' };
          turns.push(input);
          return { text: input.text };
        } },
        ui: { invalidate: () => {}, log: () => {}, toast: () => {}, panes: async () => [], open: assert.fail },
      };
      await mod['session.start']!($, {}, async () => ({}));
      assert.deepEqual(await mod['command.run']!($), {});
      const visit = (reports: boolean) => {
        serve(reports);
        const browser = spawnChild(chrome!, ['--headless=new', '--no-first-run', '--disable-background-networking', '--remote-debugging-port=0',
          `--user-data-dir=${path.join(tmp, `chrome-${reports}`)}`, url], { stdio: 'ignore', detached: true });
        const gone = new Promise((resolve) => browser.once('exit', resolve).once('error', resolve));
        const leave = () => {
          try { process.kill(-browser.pid!, 'SIGKILL'); } catch { /* Gone already. */ }
          return gone;
        };
        stops.push(leave);
        return leave;
      };

      // An answer that Claude refuses at first stays on the page, and then wakes the Orchestrator once.
      const leave = visit(false);
      await until('the answer is recorded', () => store.readActiveSourceView().pendingQuestions.every(({ status }) => status !== 'pending'));
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      assert.equal(turns.length, 0);
      busy = false;
      await until('the answer starts a turn', () => turns.length > 0);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      assert.equal(turns.length, 1);
      assert.match(turns[0]!.text, /^\[Answered AskUser .*TASK-1.*\n- Scope: Small/);
      assert.equal(turns[0]!.asUser, true);

      // The watcher, which wakes the Orchestrator for a finished Worker, does not need the page.
      await leave();
      finish();
      const watch = spawnSync('node', [path.join(repoRoot, 'scripts/watch-worker.mjs'), id,
        '--workspace', project, '--interval-ms', '50', '--timeout-sec', '20'], { encoding: 'utf8' });
      assert.match(watch.stdout, /STATUS=completed/, watch.stdout + watch.stderr);
      assert.equal(meta().orchestratorNotified, false);

      // Report on the page starts a turn, and only then marks the Worker as reported.
      visit(true);
      await until('the report starts a turn', () => turns.length > 1);
      assert.match(turns[1]!.text, new RegExp(`^\\[Workstream Worker completed\\] .*${id}`));
      await until('the Worker is marked', () => meta().orchestratorNotified === true);
    });

    it('retry by themselves after their session has closed', async (t) => {
      const { store, started, finish, spawn } = workerProject(t);
      store.initializeProject();
      store.updateProfiles({ delegationMode: 'balanced' });
      const { first, meta } = await spawn();
      await first.close();
      finish('empty');
      await until('the second attempt succeeds', () => meta().status === 'completed');
      assert.deepEqual(started().map((run) => run.resumed), [false, true]);
      assert.equal(meta().autoRetryCount, 1);
    });

    it('take a new direction, a stop and a restart from a later session', async (t) => {
      const { project, env, started, spawn } = workerProject(t);
      const { first, id, meta, hostFile } = await spawn();
      await first.close();
      const later = await session(t, env, project);

      const { worker } = await later.call('send_worker_message', { workerId: id, message: 'Use tabs' });
      await until('the CLI resumes', () => started().length === 2);
      assert.deepEqual(started().map((run) => alive(run.pid)), [false, true], 'Never two at a time');
      assert.deepEqual([started()[1].resumed, started()[1].message, worker.status], [true, 'Use tabs', 'running']);

      await later.call('interrupt_worker', { workerId: id });
      await until('the CLI stops', () => !alive(started()[1].pid));
      await until('the host ends', () => !fs.existsSync(hostFile));
      assert.equal(meta().status, 'interrupted');

      // A crash leaves the file behind, and its PID may belong to another program by now.
      fs.writeFileSync(hostFile, String(process.pid));
      await later.call('send_worker_message', { workerId: id, message: 'Go on' });
      await until('the CLI restarts', () => started().length === 3);
      assert.equal(meta().status, 'running');
      await later.call('interrupt_worker', { workerId: id });
      await until('the CLI stops again', () => !alive(started()[2].pid));
    });

    it('report why they could not start', async (t) => {
      const { project, env } = workerProject(t);
      const { call } = await session(t, env, project);
      await call('open_workstream', { workspaceRoot: project });
      await assert.rejects(call('spawn_worker', { taskId: 'TASK-9', title: 'x', prompt: 'Do the job.' }), /Task TASK-9 not found/);
      await assert.rejects(call('send_worker_message', { workerId: 'wrk_none', message: 'x' }), /not found/);
    });
  });

  it('offers no orchestration tools inside a claude worker', (t) => {
    const { env } = setup(t);
    const { command, args, env: serverEnv } = launch(env);
    const result = spawnSync(command, args, { env: { ...serverEnv, WORKSTREAM_WORKER_ID: 'wrk_a' }, encoding: 'utf8', timeout: 20_000 });
    assert.deepEqual([result.status, result.stdout], [0, '']);
  });
});
