import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { WorkstreamStore } from '../server/storage.js';
import type { WorkstreamBrief } from '../server/types.js';
import { session } from './fixtures/mcp-session.js';

it('大项目的简报和默认任务页都小于 8 KiB，详情按需读取', async t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-brief-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = new WorkstreamStore({ workspaceRoot: path.join(home, 'project'), pluginDataDir: path.join(home, 'data') });
  store.initializeProject('项目简报');
  const statuses = ['backlog', 'todo', 'staging', 'in_review', 'in_progress'] as const;
  const notes = '仅详情可见'.repeat(180);
  for (let i = 1; i <= 141; i++) {
    store.createTask({
      id: 'TASK-' + i, title: '优化项目任务列表与进度显示 ' + i, notes,
      status: i <= 100 ? 'done' : i === 101 ? 'canceled' : statuses[i % 5],
      priority: i % 2 ? 'High' : 'Low',
    });
  }
  for (let i = 1; i <= 8; i++) store.updateLedger({ historyEntry: '进度' + i, current: '核对看板' });
  const { call, frameBytes } = await session(t, home, store);
  const open = await call('open_workstream');
  const list = await call('list_tasks');
  for (const name of ['open_workstream', 'list_tasks']) assert.ok(frameBytes.get(name)! < 8192, name);
  assert.doesNotMatch(JSON.stringify([open, list]), /detectedClis|仅详情可见|planPath|githubIssue|"fields"|"links"/);
  const brief: WorkstreamBrief = open.structuredContent;
  assert.equal(brief.board.totalTasks, 141);
  assert.equal(brief.board.activeTasksTotal, 40);
  assert.equal(brief.board.doneTasksTotal, 100);
  assert.equal(brief.activeTasks.length, 15);
  assert.equal(brief.activeTasksTruncated, true);
  assert.deepEqual(brief.ledger.recentHistory.map(h => h.text), ['进度6', '进度7', '进度8']);
  assert.equal(brief.knownProjects, undefined);
  assert.match(open.content[0].text, /read_task/);
  const page = list.structuredContent;
  assert.equal(page.tasks.length, 30);
  assert.equal(page.tasksTotal, 40);
  assert.equal(page.allTasksTotal, 141);
  assert.equal(page.hasMore, true);
  assert.equal(page.limit, 30);
  assert.equal(page.offset, 0);
  assert.deepEqual(page.countsByStatus, { done: 100, canceled: 1, in_progress: 8, in_review: 8, staging: 8, todo: 8, backlog: 8 });
  assert.deepEqual(page.countsByStatus, brief.board.countsByStatus);
  assert.deepEqual(page.columns, brief.board.columns);
  for (const [index, expected] of brief.activeTasks.entries()) {
    assert.deepEqual(page.tasks[index], { ...expected, hasPlan: true });
    assert.equal(expected.status, index < 8 ? 'in_progress' : 'in_review');
  }
  assert.equal((await call('read_task', { taskId: page.tasks[0].id })).structuredContent.task.notes, notes);
  const tail = (await call('list_tasks', { offset: 30 })).structuredContent;
  assert.equal(tail.tasks.length, 10);
  assert.equal(tail.hasMore, false);
  assert.equal(tail.tasks.at(-1).status, 'backlog');
  const all = (await call('list_tasks', { includeDone: true, limit: 200 })).structuredContent;
  assert.equal(all.tasksTotal, 141);
  assert.equal(all.tasks.at(-1).status, 'canceled');
  assert.deepEqual(all.tasks.slice(0, 40), [...page.tasks, ...tail.tasks]);
  const done = (await call('list_tasks', { statuses: ['done'], limit: 4, offset: 94 })).structuredContent;
  assert.equal(done.tasksTotal, 100);
  assert.equal(done.limit, 4);
  assert.equal(done.offset, 94);
  assert.equal(done.hasMore, true);
  assert.deepEqual(done.tasks, all.tasks.slice(134, 138));
  assert.deepEqual(done.countsByStatus, page.countsByStatus);
  const canceled = (await call('list_tasks', { statuses: ['canceled'], includeDone: false })).structuredContent;
  assert.deepEqual(canceled.tasks, all.tasks.slice(-1));
  const takeover = (await call('take_over_workstream')).structuredContent;
  assert.equal(takeover.ledger.history.length, 5);
  assert.equal(takeover.state.workstreamDir, undefined);
});

it('长标题和大量交付并存时保留任务页与运行中的 Worker，打开项目不代替复核', async t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-live-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = new WorkstreamStore({ workspaceRoot: path.join(home, 'project'), pluginDataDir: path.join(home, 'data') });
  store.initializeProject();
  for (let i = 1; i <= 30; i++) store.createTask({ title: '🚀测试标题'.repeat(100) });
  fs.unlinkSync(store.taskPlanPath('TASK-1'));
  const time = new Date().toISOString();
  for (let i = 0; i < 100; i++) {
    store.saveWorkerMeta({
      workerId: 'wrk_' + i, taskId: 'TASK-1', title: '内部详情', taskSource: 'native',
      role: 'research', provider: 'codex', model: 'm', reasoningEffort: 'low',
      status: i === 0 ? 'running' : i === 1 ? 'pending' : 'completed',
      orchestratorNotified: i === 2, createdAt: time, updatedAt: time,
    });
  }
  store.addAttentionItem({ note: '内部详情', target: 'readme.md' });
  const { call, rpc, frameBytes } = await session(t, home, store);
  const brief: WorkstreamBrief = (await call('open_workstream')).structuredContent;
  assert.equal(brief.workers.total, 100);
  assert.equal(brief.workers.unreviewed, 97);
  assert.equal(brief.workers.running, 1);
  assert.equal(brief.workers.pending, 1);
  assert.equal(brief.workers.truncated, true);
  assert.equal(brief.attentionItemsTotal, 1);
  assert.doesNotMatch(JSON.stringify(brief), /内部详情/);
  assert.deepEqual(brief.workers.active.slice(0, 2).map(w => w.workerId).sort(), ['wrk_0', 'wrk_1']);
  assert.ok(!brief.workers.active.some(w => w.workerId === 'wrk_2'));
  assert.equal(brief.activeTasks.length, 15);
  assert.equal(store.readWorkerMeta('wrk_3')?.orchestratorNotified, false);
  const page = (await call('list_tasks')).structuredContent;
  assert.equal(page.tasks.length, 30);
  assert.equal(page.tasks.find((task: { id: string }) => task.id === 'TASK-1').hasPlan, false);
  for (const name of ['open_workstream', 'list_tasks']) assert.ok(frameBytes.get(name)! < 8192, name);
  for (const args of [{ limit: 201 }, { limit: 0 }, { offset: -1 }, { offset: 1.5 }]) {
    const response = await rpc('tools/call', {
      name: 'list_tasks', arguments: { workspaceRoot: store.workspaceRoot, ...args },
    }, '非法分页参数', undefined, true);
    assert.ok(response.isError);
  }
});
