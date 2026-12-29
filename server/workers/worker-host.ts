import process from 'node:process';
import { WorkstreamStore } from '../storage.js';
import type { WorkerRunMeta } from '../types.js';
import { WorkerRunner, type ResumeWorkerOptions, type SpawnWorkerOptions } from './runner.js';
import { claimHost } from './worker-owner.js';

/**
 * Runs one worker outside the server that asked for it, so that the worker outlives the Claude
 * Code session: `worker-host.js <workspaceRoot> <workerId>`, started by hosted-runner.ts.
 *
 * It does in a process of its own what WorkerRunner does inside a server: launch, transcript,
 * handoff and automatic retry. It answers once the CLI has started, and exits by itself when the
 * CLI has closed.
 */
export type HostRequest =
  | { op: 'spawn'; options: Omit<SpawnWorkerOptions, 'onStatusChange'> }
  | { op: 'resume'; message: string; options?: Omit<ResumeWorkerOptions, 'onStatusChange'> }
  | { op: 'interrupt' };
export type HostReply = { meta: WorkerRunMeta } | { error: string };

const [workspaceRoot, workerId] = process.argv.slice(2);
const store = new WorkstreamStore({ workspaceRoot });
const runner = new WorkerRunner(store, claimHost);

async function handle(request: Exclude<HostRequest, { op: 'interrupt' }>): Promise<void> {
  let reply: HostReply;
  try {
    const meta = request.op === 'spawn'
      ? await runner.spawnWorker({ ...request.options, workerId })
      : await runner.resumeWorker(workerId, request.message, request.options);
    reply = { meta };
  } catch (err) {
    reply = { error: err instanceof Error ? err.message : String(err) };
  }
  // The session may have ended meanwhile. The worker goes on without it.
  if (process.connected) process.send?.(reply, () => process.connected && process.disconnect?.());
}

process.on('message', (request: HostRequest) => {
  if (request.op === 'interrupt') runner.interruptWorker(workerId);
  else void handle(request);
});
