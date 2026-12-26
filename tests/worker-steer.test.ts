import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

// The runner resolves worker CLIs from PATH at module load time and the real
// `codex`/`droid` binaries exist on this machine, so instead of PATH shims the
// tests stub the `pi` adapter (whose binary is absent) to spawn a real
// `node -e` child. This exercises the full spawn/resume/steer path
// deterministically.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs = 8000, intervalMs = 25): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (cond()) return;
    await sleep(intervalMs);
  }
  throw new Error('waitFor timed out');
}

const CHILD_SCRIPT = `
const fs = require('fs');
fs.appendFileSync(process.env.STEER_LOG, JSON.stringify({
  mode: process.env.STEER_MODE || 'unknown',
  session: process.env.STEER_SESSION || null,
  message: process.env.STEER_MESSAGE || null,
}) + '\\n');
process.stdout.write(JSON.stringify({ sessionId: 'sess-live-1', text: 'working' }) + '\\n');
setTimeout(() => {}, 30000);
`;

let tmpRoot: string;
let steerLog: string;
let store: import('../server/storage.js').WorkstreamStore;
let WorkerRunner: typeof import('../server/workers/runner.js').WorkerRunner;
let WORKER_ADAPTERS: typeof import('../server/workers/adapters.js').WORKER_ADAPTERS;
let piAdapter: import('../server/workers/types.js').WorkerCliAdapter;
let saved: {
  detect: typeof piAdapter.detect;
  buildStartCommand: typeof piAdapter.buildStartCommand;
  buildResumeCommand: typeof piAdapter.buildResumeCommand;
};

function childSpec(
  params: import('../server/workers/types.js').WorkerStartParams,
  extra: { sessionId?: string; message?: string } = {}
): import('../server/workers/types.js').WorkerCommandSpec {
  return {
    command: process.execPath,
    cwd: params.worktreePath,
    env: {
      STEER_LOG: steerLog,
      STEER_MODE: extra.sessionId ? 'resume' : 'start',
      STEER_SESSION: extra.sessionId ?? '',
      STEER_MESSAGE: extra.message ?? '',
    },
    args: ['-e', CHILD_SCRIPT],
  };
}

function readSteerLog(): Array<{ mode: string; session: string | null; message: string | null }> {
  if (!fs.existsSync(steerLog)) return [];
  return fs
    .readFileSync(steerLog, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

before(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-steer-'));
  steerLog = path.join(tmpRoot, 'steer-log.jsonl');

  const storage = await import('../server/storage.js');
  const runnerMod = await import('../server/workers/runner.js');
  const adapters = await import('../server/workers/adapters.js');
  store = new storage.WorkstreamStore({
    workspaceRoot: tmpRoot,
    pluginDataDir: path.join(tmpRoot, 'plugin-data'),
  });
  WorkerRunner = runnerMod.WorkerRunner;
  WORKER_ADAPTERS = adapters.WORKER_ADAPTERS;
  piAdapter = WORKER_ADAPTERS.pi;

  saved = {
    detect: piAdapter.detect,
    buildStartCommand: piAdapter.buildStartCommand,
    buildResumeCommand: piAdapter.buildResumeCommand,
  };

  piAdapter.detect = () => ({
    provider: 'pi',
    label: 'Pi CLI (test stub)',
    binary: 'pi',
    available: true,
    path: process.execPath,
    version: 'test',
    suggestedModels: [],
    supportsResume: true,
    supportsOutputSchema: false,
  });
  piAdapter.buildStartCommand = (params) => childSpec(params);
  piAdapter.buildResumeCommand = (params, sessionId, message) =>
    childSpec(params, { sessionId, message });
});

after(() => {
  piAdapter.detect = saved.detect;
  piAdapter.buildStartCommand = saved.buildStartCommand;
  piAdapter.buildResumeCommand = saved.buildResumeCommand;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function spawnPiWorker(runner: InstanceType<typeof WorkerRunner>, taskId: string) {
  return runner.spawnWorker({
    taskId,
    title: 'steer target',
    prompt: 'initial direction',
    provider: 'pi',
    model: 'test-model',
    reasoningEffort: 'low',
  });
}

async function interruptAndWait(runner: InstanceType<typeof WorkerRunner>, workerId: string) {
  runner.interruptWorker(workerId);
  await waitFor(() => store.readWorkerMeta(workerId)?.status === 'interrupted');
  await sleep(200);
}

describe('WorkerRunner mid-run steering', () => {
  it('steers a live running child: old child exits, meta stays running with new pid, orchestrator_steer recorded', async () => {
    const task = store.createTask({ title: 'steer live worker' });
    const runner = new WorkerRunner(store);

    const meta = await spawnPiWorker(runner, task.id);
    assert.equal(meta.status, 'running');
    assert.ok(meta.pid, 'expected a pid for the spawned child');
    const oldPid = meta.pid!;

    await waitFor(() => store.readWorkerMeta(meta.workerId)?.sessionId === 'sess-live-1');

    const processes = (runner as unknown as { processes: Map<string, unknown> }).processes;
    assert.ok(processes.has(meta.workerId), 'expected live child registered');

    const logBefore = readSteerLog().length;
    const resumed = await runner.resumeWorker(meta.workerId, 'steer: do something else', {
      directUserTurn: false,
    });

    assert.equal(resumed.status, 'running');
    assert.ok(resumed.pid, 'expected a pid for the replacement child');
    assert.notEqual(resumed.pid, oldPid, 'replacement child should have a different pid');
    assert.equal(resumed.sessionId, 'sess-live-1', 'sessionId must be preserved across steer');
    assert.equal(resumed.latestActivity, 'Steering agent with updated direction...');

    // The old child must be gone.
    assert.throws(() => process.kill(oldPid, 0), /ESRCH/, 'old child should have exited');

    // Give any stray close/error events a moment, then confirm disk meta was
    // not clobbered by the dying child's handlers.
    await sleep(400);
    const diskMeta = store.readWorkerMeta(meta.workerId);
    assert.equal(diskMeta?.status, 'running');
    assert.equal(diskMeta?.pid, resumed.pid);
    assert.equal(diskMeta?.sessionId, 'sess-live-1');

    // The replacement child is the one registered now.
    assert.ok(processes.has(meta.workerId));

    const events = store.readWorkerLogs(meta.workerId, 500);
    assert.ok(
      events.some((l) => l.includes('"type":"orchestrator_steer"')),
      `expected orchestrator_steer event in logs, got: ${events.join('\n')}`
    );

    // The resume path should have gone through buildResumeCommand with the
    // preserved session id and the steer message.
    await waitFor(() => readSteerLog().length > logBefore);
    const steerEntries = readSteerLog().slice(logBefore);
    const resumeEntry = steerEntries.find((e) => e.mode === 'resume');
    assert.ok(resumeEntry, `expected a resume spawn, got: ${JSON.stringify(steerEntries)}`);
    assert.equal(resumeEntry.session, 'sess-live-1');
    assert.equal(resumeEntry.message, 'steer: do something else');

    await interruptAndWait(runner, meta.workerId);
  });

  it('records user_steer when directUserTurn is set on a running worker', async () => {
    const task = store.createTask({ title: 'user steer' });
    const runner = new WorkerRunner(store);
    const meta = await spawnPiWorker(runner, task.id);
    await waitFor(() => store.readWorkerMeta(meta.workerId)?.sessionId === 'sess-live-1');

    const resumed = await runner.resumeWorker(meta.workerId, 'user redirect', {
      directUserTurn: true,
    });
    assert.equal(resumed.status, 'running');

    const events = store.readWorkerLogs(meta.workerId, 500);
    assert.ok(events.some((l) => l.includes('"type":"user_steer"')));

    await interruptAndWait(runner, meta.workerId);
  });

  it('records orchestrator_rework / user_followup when resuming a non-running worker', async () => {
    const taskOrch = store.createTask({ title: 'orch rework' });
    const taskUser = store.createTask({ title: 'user followup' });
    const runner = new WorkerRunner(store);

    const orchMeta = await spawnPiWorker(runner, taskOrch.id);
    await waitFor(() => store.readWorkerMeta(orchMeta.workerId)?.sessionId === 'sess-live-1');
    await interruptAndWait(runner, orchMeta.workerId);

    const resumedOrch = await runner.resumeWorker(orchMeta.workerId, 'please rework', {
      directUserTurn: false,
    });
    assert.equal(resumedOrch.status, 'running');
    const orchEvents = store.readWorkerLogs(orchMeta.workerId, 500);
    assert.ok(orchEvents.some((l) => l.includes('"type":"orchestrator_rework"')));
    assert.ok(!orchEvents.some((l) => l.includes('"type":"orchestrator_steer"')));
    assert.equal(resumedOrch.latestActivity, 'Resuming session sess-live-1...');

    await interruptAndWait(runner, orchMeta.workerId);

    const userMeta = await spawnPiWorker(runner, taskUser.id);
    await waitFor(() => store.readWorkerMeta(userMeta.workerId)?.sessionId === 'sess-live-1');
    await interruptAndWait(runner, userMeta.workerId);

    const resumedUser = await runner.resumeWorker(userMeta.workerId, 'user follow-up', {
      directUserTurn: true,
    });
    assert.equal(resumedUser.status, 'running');
    const userEvents = store.readWorkerLogs(userMeta.workerId, 500);
    assert.ok(userEvents.some((l) => l.includes('"type":"user_followup"')));
    assert.ok(!userEvents.some((l) => l.includes('"type":"user_steer"')));

    await interruptAndWait(runner, orchMeta.workerId);
    await interruptAndWait(runner, userMeta.workerId);
  });
});
