import React, { useEffect, useRef, useState } from 'react';
import type { WorkerRunMeta, WorkstreamSnapshot } from '../types';
import { useI18n, type MessageKey } from '../i18n';
import { AgentBrandIcon } from './Icons';

interface MilestoneBarProps {
  wave: ReturnType<typeof getWaveState>;
  onOpenAgentSession: (worker: WorkerRunMeta) => void;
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
    const isUnackedFailed = w.status === 'failed' && !w.orchestratorNotified;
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
  const hasFailed = activeWorkers.some((w) => w.status === 'failed' && !w.orchestratorNotified);
  return { activeWorkers, hasFailed, visible: hasRunning || hasFailed };
}

function statusPillLabel(status: WorkerRunMeta['status'], t: (key: MessageKey, vars?: Record<string, string | number>) => string): string {
  switch (status) {
    case 'running':
      return t('wave.running');
    case 'completed':
      return t('wave.done');
    case 'failed':
      return t('wave.failed');
    case 'waiting':
      return t('wave.waiting');
    default:
      return t('wave.pending');
  }
}

function statusPillClass(status: WorkerRunMeta['status']): string {
  switch (status) {
    case 'running':
      return 'ws-wave-popover-pill running';
    case 'completed':
      return 'ws-wave-popover-pill done';
    case 'failed':
      return 'ws-wave-popover-pill failed';
    case 'waiting':
      return 'ws-wave-popover-pill waiting';
    default:
      return 'ws-wave-popover-pill pending';
  }
}

export function MilestoneBar({ wave, onOpenAgentSession }: MilestoneBarProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const { activeWorkers, hasFailed } = wave;

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: MouseEvent) => {
      const el = wrapRef.current;
      if (el && !el.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const total = activeWorkers.length;
  const completedCount = activeWorkers.filter((w) => w.status === 'completed').length;
  const progress = total > 0 ? completedCount / total : 0;

  const dotClass = hasFailed ? 'ws-wave-dot failed' : 'ws-wave-dot running';

  let label: string;
  if (total >= 2) {
    label = t('wave.waveProgress', { done: completedCount, total });
  } else if (total === 1) {
    const only = activeWorkers[0];
    label = hasFailed ? t('wave.failedTask', { taskId: only.taskId }) : t('wave.runningTask', { taskId: only.taskId });
  } else {
    label = '';
  }

  const handleRowClick = (w: WorkerRunMeta) => {
    onOpenAgentSession(w);
    setOpen(false);
  };

  return (
    <div className="ws-wave-dock-wrap" ref={wrapRef}>
      {open && (
        <div className="ws-wave-popover" role="menu">
          {activeWorkers.map((w) => (
            <button
              key={w.workerId}
              className="ws-wave-popover-row"
              onClick={() => handleRowClick(w)}
              title={w.title}
            >
              <AgentBrandIcon provider={w.provider} running={w.status === 'running'} size={13} />
              <span className="ws-wave-popover-row-task" title={w.taskId}>{w.taskId}</span>
              <span className="ws-wave-popover-row-title">{w.title}</span>
              <span className={statusPillClass(w.status)}>{statusPillLabel(w.status, t)}</span>
            </button>
          ))}
        </div>
      )}

      <button
        type="button"
        className="ws-wave-dock"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        <span className={dotClass} />
        <span className="ws-wave-dock-label">{label}</span>
        <span className="ws-wave-dock-progress" aria-hidden="true">
          <span className="ws-wave-dock-progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
        </span>
        <svg
          className={`ws-wave-dock-chevron${open ? ' open' : ''}`}
          width={11}
          height={11}
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 9V3M3.5 5.5L6 3l2.5 2.5" />
        </svg>
      </button>
    </div>
  );
}
