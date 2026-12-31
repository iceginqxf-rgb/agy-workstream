import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WorkstreamStore } from '../server/storage.js';
import type { TaskSource, WorkerTranscript, WorkstreamSnapshot as ServerSnapshot } from '../server/types.js';
import { SkillApprovals } from '../server/workers/skill-approvals.js';
import type { WorkstreamSnapshot as UiSnapshot } from '../ui/types.js';
import { hostName } from '../ui/utils/orchestrator-messages.js';

// The producer must satisfy both sidebars. UI projections need not reconstruct server records.
type SidebarInput<T extends UiSnapshot> = T;
type Snapshot = SidebarInput<ServerSnapshot>;

function seedRun(store: WorkstreamStore, title: string) {
  const task = store.createTask({ title });
  const workerId = `wrk_${task.id}`;
  store.saveWorkerMeta({
    workerId, taskId: task.id, taskSource: task.taskSource, title, role: 'implementation',
    provider: 'codex', model: 'm', reasoningEffort: 'low', status: 'completed',
    orchestratorNotified: true, createdAt: task.createdAt, updatedAt: task.createdAt,
  });
  return { taskId: task.id, workerId };
}

function dropSource(file: string) {
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete record.taskSource;
  fs.writeFileSync(file, JSON.stringify(record));
}

function assertSource(snap: Snapshot, source: TaskSource, { taskId, workerId }: ReturnType<typeof seedRun>) {
  assert.equal(snap.state.taskSource, source);
  assert.equal(snap.state.githubProject.enabled, source === 'github_project');
  assert.deepEqual(snap.tasks.map(t => [t.id, t.taskSource]), [[taskId, source]]);
  assert.deepEqual(snap.workers.map(w => [w.workerId, w.taskId, w.taskSource]), [[workerId, taskId, source]]);
}

for (const host of ['antigravity', 'claude-code'] as const) {
  it(`${host} serves compatible snapshots across binding and source changes`, async t => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-snapshot-')));
    const workspaceRoot = path.join(home, 'project');
    const pluginDataDir = path.join(home, 'data');
    const client = new Client({ name: 'snapshot-contract', version: '0.0.0' });
    t.after(async () => {
      await client.close();
      fs.rmSync(home, { recursive: true, force: true });
    });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ['--import', import.meta.resolve('tsx'), path.resolve(import.meta.dirname, '../server/index.ts')],
      cwd: home,
      env: {
        HOME: home, WORKSTREAM_DATA_DIR: pluginDataDir, PLUGIN_DATA: pluginDataDir, WORKSTREAM_HOST: host,
        ...(host === 'claude-code' && { WORKSTREAM_PROJECT_DIR: workspaceRoot }),
      },
    }));
    async function call(name: string, args: Record<string, unknown> = { workspaceRoot }) {
      const result = await client.callTool({ name, arguments: args });
      assert.notEqual(result.isError, true, `${name} ${JSON.stringify(result.content)}`);
      return result;
    }
    async function snapshot(args?: Record<string, unknown>) {
      const result = await call('app_get_snapshot', args);
      const snap = result.structuredContent as unknown as Snapshot;
      assert.equal(snap.host, host);
      return snap;
    }

    await t.test('returns an empty snapshot without a project', async () => {
      const empty = await snapshot({});
      assert.equal(empty.state.workspaceRoot, '');
      assert.equal(empty.state.initialized, false);
      assert.equal(empty.state.taskSource, 'native');
      assert.deepEqual(empty.tasks, []);
      assert.deepEqual(empty.workers, []);
      assert.deepEqual(empty.pendingQuestions, []);
    });

    const store = new WorkstreamStore({ workspaceRoot, pluginDataDir });
    store.initializeProject();
    const native = seedRun(store, 'local');

    await t.test('displays Antigravity for an orchestrator event without a host', async () => {
      store.appendWorkerEvent(native.workerId, { type: 'orchestrator_brief', text: 'legacy brief' });
      const result = await call('app_get_worker_transcript', { workspaceRoot, workerId: native.workerId });
      const { transcript } = result.structuredContent as { transcript: WorkerTranscript };
      const { prompt } = transcript.rounds[0];
      assert.equal(prompt.kind, 'orchestrator');
      assert.equal(prompt.text, 'legacy brief');
      assert.equal(hostName(prompt.host), 'Antigravity');
    });

    await t.test('keeps pending skill approvals out of model tool results', async () => {
      const route = { name: 'private-skill', description: 'PRIVATE_DESCRIPTION', path: path.join(home, 'private-route.md') };
      fs.writeFileSync(route.path, '');
      new SkillApprovals(pluginDataDir, workspaceRoot).check(route, true, {
        provider: 'codex', worktreePath: workspaceRoot, taskTitle: 'local',
      });
      const card = (await snapshot()).pendingQuestions.find(q => SkillApprovals.isCard(q.id));
      assert.ok(card);
      const details = [route.name, route.description, path.basename(route.path)];
      for (const value of details) {
        assert.ok(card.questions[0].context.includes(value));
      }
      for (const name of ['open_workstream', 'list_tasks', 'list_workers']) {
        const response = JSON.stringify(await call(name));
        for (const value of [card.id, ...details]) {
          assert.ok(!response.includes(value), `${name} exposed ${value}`);
        }
      }
    });

    await t.test('normalizes legacy records and exposes only the active source', async () => {
      const { githubProject } = store.getState();
      store.saveState({ githubProject: { ...githubProject, enabled: true, projectId: 'PVT_1' } });
      const board = seedRun(store, 'board');
      // Only the binding identifies the source of these legacy records.
      dropSource(store.statePath);
      dropSource(store.taskJsonPath(board.taskId));
      dropSource(path.join(store.workerRunDir(board.workerId), 'meta.json'));
      const bound = await snapshot();
      assert.equal(bound.state.workspaceRoot, workspaceRoot);
      assert.equal(bound.state.initialized, true);
      assertSource(bound, 'github_project', board);

      store.saveState({ githubProject });
      assertSource(await snapshot(), 'native', native);
    });
  });
}
