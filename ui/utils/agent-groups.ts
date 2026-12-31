import { hasWorkerResult, unexpectedInterruption } from '../../server/types';
/** Pure Agent grouping, shared by both sidebars and the node --test suite. */
import { isTerminalStatus } from '../../server/task-status';
import type { MessageKey } from '../i18n/translate';
import type { WorkerRunMeta, WorkstreamSnapshot } from '../types';

export type TimeWindow = 'all' | '1h' | '4h' | '8h' | '1d' | '2d' | '7d';

const HOUR_MS = 3_600_000;

const TIME_WINDOW_CUTOFFS: Record<Exclude<TimeWindow, 'all'>, number> = {
  '1h': HOUR_MS,
  '4h': 4 * HOUR_MS,
  '8h': 8 * HOUR_MS,
  '1d': 24 * HOUR_MS,
  '2d': 48 * HOUR_MS,
  '7d': 7 * 24 * HOUR_MS,
};

export const TIME_WINDOW_LABEL_KEYS: Record<TimeWindow, MessageKey> = {
  all: 'agents.window.all',
  '1h': 'agents.window.1h',
  '4h': 'agents.window.4h',
  '8h': 'agents.window.8h',
  '1d': 'agents.window.1d',
  '2d': 'agents.window.2d',
  '7d': 'agents.window.7d',
};

export const TIME_WINDOW_OPTIONS: TimeWindow[] = [
  'all',
  '1h',
  '4h',
  '8h',
  '1d',
  '2d',
  '7d',
];

// Shared cutoff check for idle/archived time-window filters: a worker matches
// when its last activity (updatedAt, falling back to createdAt) is within the
// window. Unparseable timestamps never match a bounded window.
export function matchesTimeWindow(w: WorkerRunMeta, window: TimeWindow): boolean {
  if (window === 'all') return true;
  const ts = new Date(w.updatedAt || w.createdAt).getTime();
  return Number.isFinite(ts) && Date.now() - ts <= TIME_WINDOW_CUTOFFS[window];
}

export function agentGroupingContext({ tasks, pendingQuestions }: WorkstreamSnapshot) {
  const taskStatusMap = new Map(tasks.map((task) => [task.id, task.status]));
  const waitingTaskSet = new Set<string>();
  for (const question of pendingQuestions) {
    if (question.status === 'pending' && question.taskId) waitingTaskSet.add(question.taskId);
  }
  return { taskStatusMap, waitingTaskSet };
}

function bucketAgents(workers: WorkerRunMeta[], taskStatusMap: Map<string, string>, waitingTaskSet: Set<string>) {
  const buckets: Record<'waiting' | 'running' | 'idle' | 'archived', WorkerRunMeta[]> = {
    waiting: [], running: [], idle: [], archived: [],
  };
  for (const w of workers) {
    if (w.archived) {
      buckets.archived.push(w);
    } else if (
      w.status === 'waiting' ||
      waitingTaskSet.has(w.taskId) ||
      (hasWorkerResult(w) && !w.orchestratorNotified)
    ) {
      buckets.waiting.push(w);
    } else if (w.status === 'running' || w.status === 'pending') {
      buckets.running.push(w);
    } else if (w.archived !== false && isTerminalStatus(taskStatusMap.get(w.taskId))) {
      buckets.archived.push(w);
    } else {
      buckets.idle.push(w);
    }
  }
  return buckets;
}

export function countActiveAgents(snapshot: WorkstreamSnapshot) {
  const { taskStatusMap, waitingTaskSet } = agentGroupingContext(snapshot);
  const { waiting, running } = bucketAgents(snapshot.workers, taskStatusMap, waitingTaskSet);
  return { waitingCount: waiting.length, runningCount: running.length };
}

// Pure bucketing shared by the component and tests: splits the filtered worker
// list into waiting/running/idle/archived groups, applying the per-group
// time-window cutoffs. Groups keep their slot whenever the pre-filter pool is
// non-empty so the header (and its filter) stays reachable when a window
// narrows items to zero.
export function computeAgentGroups(
  workers: WorkerRunMeta[],
  taskStatusMap: Map<string, string>,
  waitingTaskSet: Set<string>,
  idleWindow: TimeWindow,
  archivedWindow: TimeWindow,
  t?: (key: MessageKey) => string
) {
  const { waiting, running, idle: idleAll, archived: archivedAll } =
    bucketAgents(workers, taskStatusMap, waitingTaskSet);
  const idle = idleAll.filter((w) => matchesTimeWindow(w, idleWindow));
  const archived = archivedAll.filter((w) => matchesTimeWindow(w, archivedWindow));

  const groups = [
    { key: 'waiting', label: t ? t('agents.group.waiting') : 'Waiting on you', items: waiting, tone: 'active' as const },
    { key: 'running', label: t ? t('agents.group.running') : 'Running', items: running, tone: 'active' as const },
    { key: 'idle', label: t ? t('agents.group.idle') : 'Idle', items: idle, tone: 'quiet' as const },
    { key: 'archived', label: t ? t('agents.group.archived') : 'Archived', items: archived, tone: 'quiet' as const },
  ].filter(
    (g) =>
      g.items.length > 0 ||
      (g.key === 'idle' && idleAll.length > 0) ||
      (g.key === 'archived' && archivedAll.length > 0)
  );
  return { groups, idleAllCount: idleAll.length, archivedAllCount: archivedAll.length };
}

export function getWaveState(snapshot: WorkstreamSnapshot) {
  const taskStatusMap = new Map<string, string>();
  for (const t of snapshot.tasks) {
    taskStatusMap.set(t.id, t.status);
  }

  const activeSet = new Map<string, WorkerRunMeta>();

  for (const w of snapshot.workers) {
    if (w.archived) continue;

    const taskStatus = taskStatusMap.get(w.taskId);
    const isRunning = w.status === 'running';
    const isUnackedFailed = (w.status === 'failed' || unexpectedInterruption(w)) && !w.orchestratorNotified;
    const isTaskActive = taskStatus === 'in_progress' || taskStatus === 'in_review' || taskStatus === 'staging';

    if (isRunning || isUnackedFailed || isTaskActive) {
      const existing = activeSet.get(w.taskId);
      if (!existing) {
        activeSet.set(w.taskId, w);
      } else {
        const existingTs = existing.updatedAt || existing.createdAt;
        const currentTs = w.updatedAt || w.createdAt;
        if (currentTs > existingTs) {
          activeSet.set(w.taskId, w);
        }
      }
    }
  }

  const activeWorkers = Array.from(activeSet.values());
  const hasRunning = activeWorkers.some((w) => w.status === 'running');
  const hasFailed = activeWorkers.some((w) => (w.status === 'failed' || unexpectedInterruption(w)) && !w.orchestratorNotified);
  return { activeWorkers, hasFailed, visible: hasRunning || hasFailed };
}

export function workerStatusLabelKey(status: WorkerRunMeta['status']): MessageKey {
  switch (status) {
    case 'running':
      return 'wave.running';
    case 'completed':
      return 'wave.done';
    case 'failed':
      return 'wave.failed';
    case 'interrupted':
      return 'session.status.interrupted';
    case 'waiting':
      return 'wave.waiting';
    default:
      return 'wave.pending';
  }
}
