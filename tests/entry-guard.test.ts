import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkstreamStore, writeActiveWorkspaceContext } from '../server/storage.js';
import type { WorkstreamSnapshot } from '../server/types.js';
import { KnownProjectList } from '../ui/components/KnownProjectList.js';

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
  /** `hostRoot` declares the roots capability; returning null reports no roots. */
  opts: { hostRoot?: (fx: Fixture) => string | null },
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

  const client = new Client(
    { name: 'entry-guard-test', version: '0.0.0' },
    { capabilities: opts.hostRoot ? { roots: {} } : {} }
  );
  if (opts.hostRoot) {
    const hostRoot = opts.hostRoot(fx);
    client.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: hostRoot ? [{ uri: pathToFileURL(hostRoot).href }] : [],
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
  it('stays unbound when a roots-capable host reports no roots', async () => {
    await withServer({ hostRoot: () => null }, async ({ fx, snapshot, call }) => {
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

  it('stays unbound without the roots capability until active-context.json names a project', async () => {
    await withServer({}, async ({ fx, snapshot }) => {
      const contextFile = path.join(fx.dataDir, 'active-context.json');
      const cwdState = path.join(fx.cwdProject, '.workstream', 'state.json');
      const before = read(cwdState);
      const unbound: Array<[string, () => void]> = [
        ['missing file', () => fs.rmSync(contextFile)],
        ['null root', () => writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: null })],
        [
          'deleted directory',
          () => writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: path.join(fx.dataDir, 'gone') }),
        ],
      ];
      for (const [label, arrange] of unbound) {
        arrange();
        for (const name of ['open_workstream', 'app_get_snapshot']) {
          const snap = await snapshot(name);
          assert.equal(snap.state.workspaceRoot, '', `${name} ${label}`);
          assert.equal(snap.workspaceBlockedReason, undefined, `${name} ${label}`);
        }
      }
      assert.equal(read(cwdState), before);

      // The same server process picks the project up on its next rootless poll.
      writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: fx.lastActive });
      for (const name of ['app_get_snapshot', 'open_workstream']) {
        assert.equal((await snapshot(name)).state.workspaceRoot, fx.lastActive, name);
      }
      assert.equal(read(cwdState), before);
    });
  });

  it('shows an uninitialized active-context project without creating .workstream', async () => {
    await withServer({}, async ({ fx, snapshot }) => {
      writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: fx.dataDir });
      for (const name of ['open_workstream', 'app_get_snapshot']) {
        const snap = await snapshot(name);
        assert.equal(snap.state.workspaceRoot, fx.dataDir, name);
        assert.equal(snap.state.initialized, false, name);
      }
      assert.equal(fs.existsSync(path.join(fx.dataDir, '.workstream')), false);
    });
  });

  it('applies the guard to the sidebar active-context.json fallback', async () => {
    await withServer({}, async ({ fx, snapshot, call }) => {
      for (const workspaceRoot of [fx.home, fx.tmpdir, path.parse(fx.home).root, '/tmp', '/var']) {
        writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot });
        const existed = fs.existsSync(path.join(workspaceRoot, '.workstream'));
        for (const name of ['open_workstream', 'app_get_snapshot']) {
          const snap = await snapshot(name);
          assert.equal(snap.workspaceBlockedReason, 'non_project_dir', `${name} ${workspaceRoot}`);
          assert.equal(snap.state.workspaceRoot, '', `${name} ${workspaceRoot}`);
        }
        await call({ name: 'app_update_worker_profile', arguments: { uiLanguage: 'ja' } });
        assert.equal(fs.existsSync(path.join(workspaceRoot, '.workstream')), existed, workspaceRoot);
      }
    });
  });

  it('offers known projects to an unbound panel, without non-project directories', async () => {
    await withServer({ hostRoot: () => null }, async ({ fx, snapshot }) => {
      new WorkstreamStore({ workspaceRoot: fx.home, pluginDataDir: fx.dataDir }).initializeProject();
      const known = (await snapshot('app_get_snapshot')).knownProjects?.map((p) => p.workspaceRoot);
      assert.deepEqual(known?.sort(), [fx.cwdProject, fx.lastActive]);
      // Picking one is an explicit workspaceRoot, which binds on any host.
      const picked = await snapshot('app_get_snapshot', { workspaceRoot: fx.cwdProject });
      assert.equal(picked.state.workspaceRoot, fx.cwdProject);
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

describe('known project list on the connect card', () => {
  const projects = ['/work/alpha', '/work/beta'].map((workspaceRoot) => ({
    workspaceRoot,
    title: path.basename(workspaceRoot),
    lastOpenedAt: '',
    taskCount: 0,
    runningWorkerCount: 0,
  }));

  type Node = ReactElement<{ children?: unknown; onClick?: () => void }>;
  const clickables = (node: unknown): Node[] => {
    if (Array.isArray(node)) return node.flatMap(clickables);
    const el = node as Node | null;
    if (!el?.props) return [];
    return [...(el.props.onClick ? [el] : []), ...clickables(el.props.children)];
  };

  it('selects the workspaceRoot of the clicked project', () => {
    const picked: string[] = [];
    const props = { title: 'Known', projects, onSelect: (root: string) => picked.push(root) };
    for (const button of clickables(KnownProjectList(props))) button.props.onClick?.();
    assert.deepEqual(picked, ['/work/alpha', '/work/beta']);
    const html = renderToStaticMarkup(createElement(KnownProjectList, props));
    assert.match(html, /Known.*alpha.*\/work\/alpha.*beta.*\/work\/beta/);
  });

  it('renders nothing without known projects', () => {
    const props = { title: 'Known', projects: [], onSelect: () => {} };
    assert.equal(renderToStaticMarkup(createElement(KnownProjectList, props)), '');
  });
});
