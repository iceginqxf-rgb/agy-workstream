import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { it } from 'node:test';
import { PassThrough, Writable } from 'node:stream';
import { defaultGitHubProjectConfig, defaultLedger, defaultWorkerProfiles, WorkstreamStore } from '../server/storage.js';
import { compactSnapshot, FrameLimitedTransport, jsonBytes } from '../server/mcp-frame.js';
import { QuestionsSchema } from '../server/schemas.js';
import type { PendingQuestionSet, WorkerRunMeta, WorkstreamSnapshot } from '../server/types.js';
import { getWaveState } from '../ui/utils/agent-groups.js';

const root = path.resolve(import.meta.dirname, '..');
const html = path.join(root, 'dist/ui/index.html');
const special = '汉字🚀"\\\n\t\u0001';
const long = special.repeat(8000);
const marker = '最后一条回复✅';

it('#214 bounds actual UTF-8 stdio lines, preserves the last reply and acknowledges only returned workers', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-frame-'));
  const workspaceRoot = path.join(home, 'project');
  const pluginDataDir = path.join(home, 'data');
  const store = new WorkstreamStore({ workspaceRoot, pluginDataDir });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  store.initializeProject();
  for (let i = 1; i <= 220; i++) {
    store.createTask({ id: 'TASK-' + i, title: '任务 ' + i, notes: special.repeat(300) });
  }
  for (let i = 0; i < 3100; i++) fs.writeFileSync(path.join(store.sharedDir, '文件-' + i), '');
  const latest = path.join(store.sharedDir, 'latest');
  fs.writeFileSync(latest, '');
  fs.utimesSync(latest, new Date(), new Date(Date.now() + 60000));

  for (let i = 0; i < 310; i++) {
    const workerId = 'wrk_' + i;
    const timestamp = new Date(Date.now() - i * 1000).toISOString();
    store.saveWorkerMeta({
      workerId, taskId: 'TASK-1', taskSource: 'native', title: 'test', role: 'research',
      status: 'completed', provider: 'codex', model: 'gpt-5', reasoningEffort: 'high',
      latestActivity: special.repeat(180), orchestratorNotified: false,
      createdAt: timestamp, updatedAt: timestamp, finishedAt: timestamp,
    });
    store.saveHandoff({
      workerId, timestamp, taskId: 'TASK-1', successState: 'success', returnToOrchestrator: true,
      handoff: {
        whatWasImplemented: special.repeat(400), whatWasLeftUndone: '', salientSummary: special.repeat(300),
        verification: { commandsRun: [] }, discoveredIssues: [],
      },
    });
  }
  const workerId = 'wrk_0';
  for (const id of [workerId, 'wrk_1']) {
    const append = (event: object) => store.appendWorkerEvent(id, { raw: JSON.stringify(event) });
    for (let i = 0; i < (id === workerId ? 32 : 8); i++) {
      store.appendWorkerEvent(id, { type: 'user_followup', text: String(i) });
      append({ type: 'item.completed', item: { type: 'agent_message', text: long + i } });
    }
    store.appendWorkerEvent(id, { type: 'user_followup', text: '最新一轮' });
    append({ type: 'item.completed', item: { type: 'agent_message', text: long.repeat(3) + marker } });
    append({ type: 'turn.completed' });
    assert.ok(fs.statSync(store.workerEventsPath(id)).size > 1024 ** 2);
  }
  store.queueQuestions({ questions: questionSet('first', '这是第一个问题').questions });
  store.queueQuestions({ questions: questionSet('second', long).questions });
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(root, 'server/index.ts')], {
    cwd: workspaceRoot, stdio: ['pipe', 'pipe', 'inherit'],
    env: { HOME: home, PATH: process.env.PATH, WORKSTREAM_DATA_DIR: pluginDataDir, WORKSTREAM_UI_HTML: html },
  });
  t.after(() => child.kill());
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let nextId = 0;
  async function rpc(method: string, params: object, label = method, id: number | string = ++nextId) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const { value } = await replies.next();
    assert.ok(value);
    const bytes = Buffer.byteLength(value) + 1;
    t.diagnostic(label + ' ' + bytes + ' B');
    assert.ok(bytes < (method === 'resources/read' ? 1024 : 512) * 1024);
    if (method === 'tools/call') assert.doesNotMatch(value, /\ufffd|\\ud[89ab][0-9a-f]{2}|\\ud[cdef][0-9a-f]{2}/i);
    const response = JSON.parse(value);
    assert.equal(response.id, id);
    assert.ok(response.result && !response.result.isError, value.slice(0, 500));
    return response.result;
  }
  const call = (name: string, args = {}) => rpc('tools/call', { name, arguments: { workspaceRoot, ...args } }, name);
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'probe', version: '1' } });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  for (const name of ['open_workstream', 'app_get_snapshot']) {
    const snap = (await call(name)).structuredContent;
    assert.equal(snap.truncated, true);
    assert.equal(snap.pendingQuestionsTotal, 2);
    assert.equal(snap.pendingQuestions.length, 2);
    assert.equal(snap.tasks.length, 220);
    assert.equal(snap.workers.length, 310);
    assert.ok(snap.tasks[0].links.some((link: object) => 'document' in link));
    assert.equal(snap.sharedFilesTotal, 3101);
    assert.equal(snap.sharedFiles[0].relativePath, 'latest');
    assert.ok(snap.sharedFiles.length <= 150);
    assert.ok(snap.handoffs[workerId].handoff.whatWasImplemented.length < 400);
  }
  const tasks = (await call('list_tasks')).structuredContent;
  assert.equal(tasks.tasks.length, 220);
  assert.equal(tasks.truncated, true);
  const oversized = await rpc('tools/call', {
    name: 'list_workers', arguments: { workspaceRoot, includeHandoffs: true },
  }, 'oversized envelope', '汉'.repeat(30000));
  assert.ok(oversized.structuredContent.truncated && oversized.structuredContent.hint);
  assert.equal(oversized.structuredContent.workers, undefined);
  assert.equal(store.readWorkerMeta(workerId)?.orchestratorNotified, false);
  const list = (await call('list_workers', { includeHandoffs: true })).structuredContent;
  assert.equal(list.truncated, true);
  assert.ok(list.workers.length > 0 && list.workers.length < 310);
  const single = (await call('list_workers', { workerId: 'wrk_1' })).structuredContent;
  assert.equal(store.readWorkerMeta(workerId)?.orchestratorNotified, true);
  assert.equal(store.readWorkerMeta('wrk_309')?.orchestratorNotified, false);
  assert.equal(single.handoffs.wrk_1.handoff.whatWasImplemented, special.repeat(400));
  const workers = (await call('list_workers')).structuredContent;
  assert.equal(workers.workers.length, 310);
  assert.deepEqual(workers.handoffs, {});
  for (const maxBytes of [undefined, 500, 65536]) {
    const logs = await call('get_worker_logs', { workerId, tail: 500, maxBytes });
    const text = logs.content[0].text;
    assert.ok(Buffer.byteLength(text) <= (maxBytes ?? 49152));
    assert.ok(text.includes(marker));
    assert.equal(logs.structuredContent.truncated, true);
    assert.ok(!JSON.stringify(logs.structuredContent.lines).includes(marker));
    for (const line of text.split('\n')) {
      assert.ok(Buffer.byteLength(line) <= 8192);
      JSON.parse(line);
    }
  }
  for (const id of [workerId, 'wrk_1']) {
    const result = (await call('app_get_worker_transcript', { workerId: id })).structuredContent;
    assert.equal(result.truncated, true);
    const round = result.transcript.rounds.at(-1);
    assert.equal(round.prompt.text, '最新一轮');
    assert.ok(round.segments.at(-1).text.endsWith(marker));
    assert.ok(result.transcript.entries.at(-1).text.endsWith(marker));
  }
  store.appendWorkerEvent('wrk_2', { raw: JSON.stringify({ type: 'message', role: 'assistant', text: long.repeat(32) + marker }) });
  store.appendWorkerEvent('wrk_2', { raw: JSON.stringify({ type: 'turn.completed' }) });
  const huge = (await call('app_get_worker_transcript', { workerId: 'wrk_2' })).structuredContent;
  assert.ok(huge.transcript.rounds.at(-1).segments.at(-1).text.endsWith(marker));
  store.appendWorkerEvent('wrk_3', { text: 'small' });
  const small = await call('get_worker_logs', { workerId: 'wrk_3' });
  assert.deepEqual(small.structuredContent.lines, [small.content[0].text]);
  fs.writeFileSync(store.taskPlanPath('TASK-1'), long.repeat(6));
  const fallback = (await call('read_task', { taskId: 'TASK-1' })).structuredContent;
  assert.ok(fallback.truncated && fallback.hint);
  assert.equal((await call('read_task', { taskId: 'TASK-2' })).structuredContent.task.id, 'TASK-2');
  if (fs.existsSync(html)) {
    const resource = await rpc('resources/read', { uri: 'ui://workstream/app.html' });
    assert.equal(resource.contents[0].text, fs.readFileSync(html, 'utf8'));
  }
});

function largeSnapshot(): WorkstreamSnapshot {
  const createdAt = '2026-01-01T00:00:00Z';
  const timestamps = { createdAt, updatedAt: createdAt };
  return {
    state: {
      ...timestamps, active: true, title: 'test', workspaceRoot: '/project', workstreamDir: '/project/.workstream',
      taskSource: 'native', githubProject: defaultGitHubProjectConfig(),
    },
    tasks: Array.from({ length: 650 }, (_, i) => ({
      ...timestamps, id: 'TASK-' + i, taskSource: 'native', status: 'done', stage: null,
      title: '历史记录', notes: special.repeat(150), fields: {}, links: [],
    })),
    pendingQuestions: [], workers: [], handoffs: {}, waitingTaskIds: [], sharedFiles: [],
    attentionItems: [], threads: [], ledger: defaultLedger(), profiles: defaultWorkerProfiles(), detectedClis: [],
  };
}

function questionSet(id: string, context: string): PendingQuestionSet {
  const questions = QuestionsSchema.parse([{ header: '选择', question: '准备好了吗？', context, options: ['是', '否'] }]);
  return { id, owner: 'orchestrator', status: 'pending', taskId: 'TASK-0', createdAt: new Date().toISOString(), questions };
}

it('#214 keeps the Inbox pending when the newest valid question exceeds the old budget', () => {
  const source = largeSnapshot();
  source.pendingQuestions = [
    { ...questionSet('old', '这是历史问题'), status: 'answered' },
    questionSet('first', '这是第一个问题'), questionSet('new', '大'.repeat(11000)),
  ];
  const snap = compactSnapshot(source);
  assert.deepEqual(snap.pendingQuestions.map(q => q.id), ['first', 'new']);
  assert.equal(snap.pendingQuestionsTotal, 2);
  assert.ok(snap.tasks.some(t => t.id === 'TASK-0'));
  assert.ok(jsonBytes(snap) <= 480 * 1024);
});

it('#214 prioritizes older running, waiting, pending and unacknowledged workers and their tasks over history', () => {
  const source = largeSnapshot();
  const worker = (i: number, status: WorkerRunMeta['status'], archived: boolean): WorkerRunMeta => {
    const createdAt = new Date(1_700_000_000_000 + i * 1000).toISOString();
    return {
      workerId: 'wrk_' + i, taskId: 'TASK-' + i, taskSource: 'native', role: 'research',
      status, archived, orchestratorNotified: archived, model: 'gpt-5', reasoningEffort: 'high',
      title: 'test', provider: 'codex', latestActivity: special.repeat(80), createdAt, updatedAt: createdAt,
    };
  };
  const important = [worker(0, 'running', false), worker(1, 'waiting', false),
    worker(2, 'completed', false), worker(3, 'pending', false), worker(4, 'failed', false)];
  const history = Array.from({ length: 310 }, (_, i) => worker(314 - i, 'completed', true));
  source.workers = [...history, ...important];
  const snap = compactSnapshot(source);
  assert.equal(getWaveState(source).visible, true);
  assert.equal(getWaveState(snap).visible, true);
  for (const { workerId, taskId } of important) {
    assert.ok(snap.workers.some(w => w.workerId === workerId), workerId);
    assert.ok(snap.tasks.some(t => t.id === taskId), taskId);
  }
  assert.ok(jsonBytes(snap) <= 480 * 1024);
});

const response = { jsonrpc: '2.0' as const, id: 1, result: { content: [] } };
it('#214 never acknowledges a failed stdout write', async () => {
  const output = new Writable({ write() { throw new Error('write failed'); } });
  const transport = new FrameLimitedTransport(new PassThrough(), output);
  let acknowledged = false;
  transport.afterSend({ requestId: 1, signal: new AbortController().signal }, () => { acknowledged = true; });
  await assert.rejects(transport.send(response), /write failed/);
  assert.equal(acknowledged, false);
});

for (const outcome of ['success', 'async error', 'disconnect', 'abort', 'closed transport'] as const) {
  it('#214 gates acknowledgement on completion of stdout write: ' + outcome, async () => {
    let finish!: (error?: Error) => void;
    const output = new Writable({ write(_chunk, _encoding, done) { finish = done; } });
    const transport = new FrameLimitedTransport(new PassThrough(), output);
    const request = new AbortController();
    let count = 0;
    transport.afterSend({ requestId: 1, signal: request.signal }, () => count++);
    const sent = transport.send(response);
    await Promise.resolve();
    assert.equal(count, 0);
    if (outcome === 'async error') {
      finish(new Error('EPIPE'));
      await assert.rejects(sent, /EPIPE/);
    } else if (outcome === 'disconnect') {
      output.destroy();
      await assert.rejects(sent, /closed/);
    } else if (outcome === 'closed transport') {
      await transport.close();
      finish();
      await assert.rejects(sent, /closed/);
    } else {
      if (outcome === 'abort') request.abort();
      finish();
      await sent;
    }
    assert.equal(count, outcome === 'success' ? 1 : 0);
  });
}

it('#214 preserves answer identity, pending totals and multiple cards under extreme Inbox pressure', () => {
  const source = largeSnapshot();
  const last = questionSet('latest', long);
  source.pendingQuestions = Array.from({ length: 40 }, (_, i) => questionSet(String(i), special.repeat(1300)));
  source.pendingQuestions.push(last);
  const snap = compactSnapshot(source);
  assert.equal(snap.pendingQuestions.length, 41);
  assert.equal(snap.pendingQuestionsTotal, 41);
  const question = snap.pendingQuestions.at(-1)!.questions[0];
  assert.equal(question.question, last.questions[0].question);
  assert.deepEqual(question.options, last.questions[0].options);
  assert.ok(jsonBytes(snap) <= 480 * 1024);
  last.questions[0].options = [long];
  const preview = compactSnapshot(source).pendingQuestions.at(-1)!;
  assert.equal(preview.id, last.id);
  assert.deepEqual(preview.questions[0].options, []);
  assert.equal(preview.status, 'pending');
  const crowded = largeSnapshot();
  crowded.pendingQuestions = Array.from({ length: 500 }, (_, i) => questionSet(String(i), special.repeat(100)));
  const bounded = compactSnapshot(crowded);
  assert.equal(bounded.pendingQuestionsTotal, 500);
  assert.ok(bounded.pendingQuestions.length >= 2 && bounded.pendingQuestions.length < 500);
  assert.ok(jsonBytes(bounded) <= 480 * 1024);
});
