import React, { useMemo, useState } from 'react';
import type { WorkerRunMeta, WorkstreamSnapshot } from '../types';
import { AgentBrandIcon, IconChevron } from './Icons';

interface MilestoneBarProps {
  snapshot: WorkstreamSnapshot;
  onOpenAgentSession: (worker: WorkerRunMeta) => void;
}

function computeActiveWaveWorkers(snapshot: WorkstreamSnapshot): WorkerRunMeta[] {
  const taskStatusMap = new Map<string, string>();
  for (const t of snapshot.tasks) {
    taskStatusMap.set(t.id, t.status);
  }

  const activeSet = new Map<string, WorkerRunMeta>();

  for (const w of snapshot.workers) {
    if (w.archived) continue;

    const taskStatus = taskStatusMap.get(w.taskId);
    const isRunning = w.status === 'running';
    const isUnackedFailed = w.status === 'failed' && !w.orchestratorNotified;
    const isTaskActive = taskStatus === 'in_progress' || taskStatus === 'in_review';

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

  return Array.from(activeSet.values());
}

function statusPillLabel(status: WorkerRunMeta['status']): string {
  switch (status) {
    case 'running':
      return 'Running';
    case 'completed':
      return 'Done';
    case 'failed':
      return 'Failed';
    case 'waiting':
      return 'Waiting';
    default:
      return 'Pending';
  }
}

function statusPillClass(status: WorkerRunMeta['status']): string {
  switch (status) {
    case 'running':
      return 'ws-mb-pill running';
    case 'completed':
      return 'ws-mb-pill done';
    case 'failed':
      return 'ws-mb-pill failed';
    case 'waiting':
      return 'ws-mb-pill waiting';
    default:
      return 'ws-mb-pill pending';
  }
}

export function MilestoneBar({ snapshot, onOpenAgentSession }: MilestoneBarProps) {
  const [open, setOpen] = useState(false);

  const activeWorkers = useMemo(() => computeActiveWaveWorkers(snapshot), [snapshot]);

  const hasRunning = activeWorkers.some((w) => w.status === 'running');
  const hasFailed = activeWorkers.some((w) => w.status === 'failed' && !w.orchestratorNotified);

  if (!hasRunning && !hasFailed) {
    return null;
  }

  const total = activeWorkers.length;
  const completedCount = activeWorkers.filter((w) => w.status === 'completed').length;
  const progress = total > 0 ? completedCount / total : 0;

  const dotClass = hasFailed ? 'ws-mb-dot failed' : 'ws-mb-dot running';

  let label: string;
  if (total >= 2) {
    label = `Wave · ${completedCount}/${total} done`;
  } else if (total === 1) {
    const only = activeWorkers[0];
    label = hasFailed ? `Failed · ${only.taskId}` : `Running · ${only.taskId}`;
  } else {
    label = '';
  }

  const handleRowClick = (w: WorkerRunMeta) => {
    onOpenAgentSession(w);
    setOpen(false);
  };

  return (
    <div className="ws-mb-root">
      <div className="ws-mb-strip" onClick={() => setOpen((o) => !o)} role="button" tabIndex={0}>
        <span className={dotClass} />
        <span className="ws-mb-label">{label}</span>
        <span className="ws-mb-progress">
          <span className="ws-mb-progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
        </span>
        <span className="ws-mb-chevron">
          <IconChevron open={open} />
        </span>
      </div>

      {open && (
        <div className="ws-mb-drawer">
          {activeWorkers.map((w) => (
            <button
              key={w.workerId}
              className="ws-mb-row"
              onClick={() => handleRowClick(w)}
              title={w.title}
            >
              <AgentBrandIcon provider={w.provider} running={w.status === 'running'} size={13} />
              <span className="ws-mb-row-task">{w.taskId}</span>
              <span className="ws-mb-row-title">{w.title}</span>
              <span className={statusPillClass(w.status)}>{statusPillLabel(w.status)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
