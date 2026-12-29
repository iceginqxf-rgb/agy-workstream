import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { WorkerRunMeta } from '../types.js';
import { createWorkerId, WorkerRunner, type ResumeWorkerOptions, type SpawnWorkerOptions } from './runner.js';
import type { HostReply, HostRequest } from './worker-host.js';
import { readHost } from './worker-owner.js';

const HOST = fileURLToPath(new URL('./worker-host.js', import.meta.url));

/**
 * The runner of a server that ends with its session, as in Claude Code. It hands every CLI to a
 * detached worker host, and reaches it afterwards through the files in the run directory.
 */
export class HostedWorkerRunner extends WorkerRunner {
  private readonly launching = new Map<string, ChildProcess>();
  private lastSpawn: Promise<unknown> = Promise.resolve();

  override isWorkerProcessRunning(workerId: string): boolean {
    return readHost(this.store.workerRunDir(workerId)) !== null;
  }

  override spawnWorker({ onStatusChange: _, ...options }: SpawnWorkerOptions): Promise<WorkerRunMeta> {
    // One at a time: the check for a free write slot and the record that takes it are in the host.
    const spawned = this.lastSpawn.then(() => this.launch(createWorkerId(), { op: 'spawn', options }));
    this.lastSpawn = spawned.catch(() => undefined);
    return spawned;
  }

  override async resumeWorker(
    workerId: string,
    message: string,
    opts?: ResumeWorkerOptions | SpawnWorkerOptions['onStatusChange']
  ): Promise<WorkerRunMeta> {
    if (this.launching.has(workerId)) throw new Error(`Worker ${workerId} is already being resumed.`);
    const { onStatusChange: _, ...options } = typeof opts === 'function' ? {} as ResumeWorkerOptions : opts ?? {};
    return this.launch(workerId, { op: 'resume', message, options });
  }

  override interruptWorker(workerId: string): WorkerRunMeta {
    // A host that is still preparing the launch has not looked at the record for a stop yet.
    this.launching.get(workerId)?.send({ op: 'interrupt' } satisfies HostRequest, () => undefined);
    return super.interruptWorker(workerId);
  }

  private launch(workerId: string, request: HostRequest): Promise<WorkerRunMeta> {
    const host = fork(HOST, [this.store.workspaceRoot, workerId], {
      cwd: this.store.workspaceRoot,
      env: { ...process.env, WORKSTREAM_DATA_DIR: this.store.pluginDataDir },
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    this.launching.set(workerId, host);
    return new Promise<WorkerRunMeta>((resolve, reject) => {
      host.once('message', (reply: HostReply) => {
        if ('error' in reply) reject(new Error(reply.error));
        else resolve(reply.meta);
      });
      host.once('error', reject);
      host.once('exit', (code) => reject(new Error(`Worker ${workerId} could not be started (host exited with ${code}).`)));
      host.send(request, (err) => err && reject(err));
    }).finally(() => {
      this.launching.delete(workerId);
      host.unref();
    });
  }
}
