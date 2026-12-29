import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pidMayBeAlive } from './worktree-cleanup.js';

/**
 * Files in a worker's run directory by which the processes of one project agree on who runs it.
 *
 * - `host.pid` names the worker host (worker-host.ts) that owns the CLI process.
 * - `release` asks the owner, a host or another server, to end the CLI without calling the turn
 *   interrupted, because the asking process carries on with the same session.
 */
const HOST_FILE = 'host.pid';
const RELEASE_FILE = 'release';
const RELEASE_TIMEOUT_MS = 6000;

function readPid(file: string): number | null {
  try {
    return Number(fs.readFileSync(file, 'utf8')) || null;
  } catch {
    return null;
  }
}

/** The host names its worker in its arguments, so a PID that was given out again is not taken for it. */
function isHostOf(pid: number, runDir: string): boolean {
  if (!pidMayBeAlive(pid)) return false;
  try {
    const command = execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
    return command.includes(path.basename(runDir));
  } catch (err) {
    // ps exits with 1 when the process has just ended. Without ps, the PID has to do.
    return (err as { status?: number | null }).status !== 1;
  }
}

/** PID of the live host that owns the worker. */
export function readHost(runDir: string): number | null {
  const pid = readPid(path.join(runDir, HOST_FILE));
  return pid && isHostOf(pid, runDir) ? pid : null;
}

/** Makes this process the host of a worker until it exits. */
export function claimHost(runDir: string): void {
  const file = path.join(runDir, HOST_FILE);
  if (readPid(file) === process.pid) return;
  if (readHost(runDir)) throw new Error(`Worker ${path.basename(runDir)} is already being resumed.`);
  fs.rmSync(file, { force: true });
  try {
    fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
  } catch {
    throw new Error(`Worker ${path.basename(runDir)} is already being resumed.`);
  }
  process.once('exit', () => {
    if (readPid(file) === process.pid) fs.rmSync(file, { force: true });
  });
}

export function isReleaseRequested(runDir: string, childPid: number | undefined): boolean {
  const pid = readPid(path.join(runDir, RELEASE_FILE));
  return pid !== null && (pid === process.pid || pid === childPid);
}

export interface WorkerOwner {
  host: number | null;
  child: number | null;
}

/** Another process that runs this worker now, or null. */
export function findOwner(runDir: string, childPid: number | null | undefined): WorkerOwner | null {
  const host = readHost(runDir);
  const child = childPid && pidMayBeAlive(childPid) ? childPid : null;
  return host !== process.pid && (host || child) ? { host, child } : null;
}

/**
 * Has the owner end the CLI, and waits until both are gone and the last output is saved, so that
 * two CLIs never share a worktree.
 */
export async function releaseWorker(runDir: string, { host, child }: WorkerOwner): Promise<void> {
  const file = path.join(runDir, RELEASE_FILE);
  fs.writeFileSync(file, String(host ?? child));
  try {
    const hostFile = path.join(runDir, HOST_FILE);
    const deadline = Date.now() + RELEASE_TIMEOUT_MS;
    while (pidMayBeAlive(child) || (host && readPid(hostFile) === host && pidMayBeAlive(host))) {
      if (Date.now() > deadline) {
        throw new Error(`Worker ${path.basename(runDir)} is still running in another session. Its process ${child ?? host} did not stop.`);
      }
      await delay(50);
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
}
