import { setTimeout as delay } from 'node:timers/promises';
import { prepareFileLock, type Unlock } from '../file-lock.js';

// The uncontended path stays synchronous: a stop immediately after resume
// must see the new turn. Only a competing process makes dispatch yield.
export function lockWorkspaceWriteSlot(workstreamDir: string): Unlock | Promise<Unlock> {
  const { attempt, discard, deadline } = prepareFileLock(workstreamDir, 'workspace-write-slot');
  async function retry() {
    for (let wait = 10; Date.now() < deadline; wait = Math.min(wait * 2, 100)) {
      await delay(wait);
      const unlock = attempt();
      if (unlock) return unlock;
    }
    // Never evict a live writer paused inside the critical section.
    throw new Error('Workspace write slot is busy. Try again.');
  }
  try {
    return attempt() ?? retry().catch(discard);
  } catch (error) {
    return discard(error);
  }
}
