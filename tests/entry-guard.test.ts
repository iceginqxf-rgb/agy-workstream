import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { WorkstreamStore, writeActiveWorkspaceContext } from '../server/storage.js';
import type { WorkstreamSnapshot } from '../server/types.js';

const repoRoot = path.resolve(import.meta.dirname, '..');

interface Fixture {
  dataDir: string;
  home: string;
  tmpdir: string;
  /** Initialized project recorded in active-context.json. */
  lastActive: string;
  /** Initialized project the server process is started in. */
  cwdProject: string;
}

async function withServer(
  opts: { hostRoot?: (fx: Fixture) => string },
  run: (ctx: {
    fx: Fixture;
    snapshot: (name: string, args?: Record<string, unknown>) => Promise<WorkstreamSnapshot>;
    call: Client['callTool'];
    stderr: () => string;
  }) => Promise<void>
): Promise<void> {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-entry-')));
  const fx: Fixture = {
    dataDir: path.join(tmp, 'data'),
    home: path.join(tmp, 'home'),
    tmpdir: path.join(tmp, 'tmpdir'),
    lastActive: path.join(tmp, 'last-active'),
    cwdProject: path.join(tmp, 'cwd-project'),
  };
  for (const dir of Object.values(fx)) fs.mkdirSync(dir, { recursive: true });
  for (const project of [fx.lastActive, fx.cwdProject]) {
    new WorkstreamStore({ workspaceRoot: project, pluginDataDir: fx.dataDir }).initializeProject();
  }
  writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: fx.lastActive });

  const hostRoot = opts.hostRoot?.(fx);
  const client = new Client(
    { name: 'entry-guard-test', version: '0.0.0' },
    { capabilities: hostRoot ? { roots: {} } : {} }
  );
  if (hostRoot) {
    client.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: [{ uri: pathToFileURL(hostRoot).href }],
    }));
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), path.join(repoRoot, 'server', 'index.ts')],
    cwd: fx.cwdProject,
    stderr: 'pipe',
    env: {
      ...(process.env as Record<string, string>),
      HOME: fx.home,
      TMPDIR: fx.tmpdir,
      WORKSTREAM_DATA_DIR: fx.dataDir,
      PLUGIN_DATA: fx.dataDir,
    },
  });
  let stderr = '';
  transport.stderr?.on('data', (chunk) => {
    stderr += String(chunk);
  });
  try {
    await client.connect(transport);
    await run({
      fx,
      call: client.callTool.bind(client),
      snapshot: async (name, args = {}) => {
        const res = await client.callTool({ name, arguments: args });
        assert.notEqual(res.isError, true, JSON.stringify(res.content));
        return res.structuredContent as unknown as WorkstreamSnapshot;
      },
      stderr: () => stderr,
    });
  } finally {
    await client.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

describe('sidebar entry workspace resolution', () => {
  it('stays unbound without host roots instead of guessing from active-context.json or cwd', async () => {
    await withServer({}, async ({ fx, snapshot, call }) => {
      const states = [fx.lastActive, fx.cwdProject].map((p) =>
        path.join(p, '.workstream', 'state.json')
      );
      const before = states.map(read);
      for (const name of ['open_workstream', 'app_get_snapshot']) {
        const snap = await snapshot(name);
        assert.equal(snap.state.workspaceRoot, '', name);
        assert.equal(snap.workspaceBlockedReason, undefined, name);
      }
      await call({ name: 'app_update_worker_profile', arguments: { uiLanguage: 'ja' } });
      assert.equal(fs.existsSync(path.join(fx.lastActive, '.workstream', 'worker-profiles.json')), false);
      assert.deepEqual(states.map(read), before);

      // Model-side tools keep the active-context.json fallback.
      const res = await call({ name: 'create_task', arguments: { title: 'fallback' } });
      assert.notEqual(res.isError, true);
      assert.equal(fs.existsSync(path.join(fx.lastActive, '.workstream', 'tasks', 'TASK-1')), true);
    });
  });

  it('binds the host root and an explicit workspaceRoot', async () => {
    await withServer({ hostRoot: (fx) => fx.cwdProject }, async ({ fx, snapshot }) => {
      for (const name of ['open_workstream', 'app_get_snapshot']) {
        assert.equal((await snapshot(name)).state.workspaceRoot, fx.cwdProject, name);
        assert.equal(
          (await snapshot(name, { workspaceRoot: fx.lastActive })).state.workspaceRoot,
          fx.lastActive,
          name
        );
      }
    });
  });

  it('rejects non-project directories without writing to them', async () => {
    await withServer({}, async ({ fx, snapshot, call, stderr }) => {
      const dirs = [fx.home, fx.tmpdir, path.parse(fx.home).root, '/tmp', '/var'];
      const hadWorkstream = () => dirs.map((d) => fs.existsSync(path.join(d, '.workstream')));
      const before = hadWorkstream();
      const registry = () =>
        ['active-context.json', 'projects.json'].map((f) => read(path.join(fx.dataDir, f)));
      const registryBefore = registry();

      for (const workspaceRoot of dirs) {
        for (const name of ['open_workstream', 'app_get_snapshot', 'app_init_workstream']) {
          const snap = await snapshot(name, { workspaceRoot });
          assert.equal(snap.workspaceBlockedReason, 'non_project_dir', `${name} ${workspaceRoot}`);
          assert.equal(snap.state.workspaceRoot, '', `${name} ${workspaceRoot}`);
        }
        const res = await call({ name: 'create_task', arguments: { title: 'x', workspaceRoot } });
        assert.equal(res.isError, true, workspaceRoot);
        assert.match(JSON.stringify(res.content), /not a project folder/);
      }

      assert.deepEqual(hadWorkstream(), before);
      assert.deepEqual(registry(), registryBefore);
      assert.equal(stderr(), '');
    });
  });

  it('rejects a non-project host root on every path', async () => {
    await withServer({ hostRoot: (fx) => fx.home }, async ({ fx, snapshot, call }) => {
      for (const name of ['open_workstream', 'app_get_snapshot']) {
        assert.equal((await snapshot(name)).workspaceBlockedReason, 'non_project_dir', name);
      }
      const res = await call({ name: 'create_task', arguments: { title: 'x' } });
      assert.equal(res.isError, true);
      await call({ name: 'app_update_worker_profile', arguments: { uiLanguage: 'ja' } });
      assert.equal(fs.existsSync(path.join(fx.home, '.workstream')), false);
    });
  });

  it('applies the guard to the model-side active-context.json fallback', async () => {
    await withServer({}, async ({ fx, call }) => {
      writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: fx.home });
      const res = await call({ name: 'create_task', arguments: { title: 'x' } });
      assert.equal(res.isError, true);
      assert.match(JSON.stringify(res.content), /not a project folder/);
      assert.equal(fs.existsSync(path.join(fx.home, '.workstream')), false);
    });
  });
});
