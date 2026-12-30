import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pidMayBeAlive } from './worktree-cleanup.js';

// Publish a non-empty directory atomically. Its unique entry means two stale-lock
// cleaners cannot unlink a successor's marker, even if both observed the dead PID.
type Unlock = () => void;

// The uncontended path stays synchronous: a stop immediately after resume
// must see the new turn. Only a competing process makes dispatch yield.
export function lockWorkspaceWriteSlot(workstreamDir: string): Unlock | Promise<Unlock> {
  const locks = path.join(workstreamDir, 'locks');
  fs.mkdirSync(locks, { recursive: true });
  const slot = path.join(locks, 'workspace-write-slot.lock');
  const candidate = fs.mkdtempSync(path.join(locks, 'writer-'));
  const marker = process.pid + '-' + path.basename(candidate);
  const attempt = (): Unlock | null => {
    try {
      fs.renameSync(candidate, slot);
      return () => removeOwner(slot, marker);
    } catch (err) {
      if (!['ENOTEMPTY', 'EEXIST'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
    }
    try {
      const [owner] = fs.readdirSync(slot);
      if (owner && !pidMayBeAlive(Number(owner.split('-')[0]))) removeOwner(slot, owner);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    return null;
  };
  const discard = (error: unknown): never => {
    fs.rmSync(candidate, { recursive: true, force: true });
    throw error;
  };
  async function retry() {
    const deadline = Date.now() + 5000;
    for (let wait = 10; Date.now() < deadline; wait = Math.min(wait * 2, 100)) {
      await delay(wait);
      const unlock = attempt();
      if (unlock) return unlock;
    }
    // Never evict a live writer paused inside the critical section.
    throw new Error('Workspace write slot is busy. Try again.');
  }
  try {
    fs.writeFileSync(path.join(candidate, marker), JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
    return attempt() ?? retry().catch(discard);
  } catch (error) {
    return discard(error);
  }
}

function removeOwner(slot: string, marker: string) {
  fs.unlinkSync(path.join(slot, marker));
  try {
    fs.rmdirSync(slot);
  } catch (err) {
    // Another rename may already have replaced the empty directory.
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
  }
}
