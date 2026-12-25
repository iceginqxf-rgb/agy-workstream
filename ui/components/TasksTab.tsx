import React from 'react';
import type { TaskRecord, WorkstreamSnapshot } from '../types';

interface TasksTabProps {
  snapshot: WorkstreamSnapshot;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
}

const GROUPS: Array<{ key: string; label: string; filter: (t: TaskRecord, waiting: Set<string>) => boolean }> = [
  { key: 'waiting', label: 'Waiting on You', filter: (t, w) => w.has(t.id) },
  { key: 'in_review', label: 'In Review', filter: (t, w) => t.status === 'in_review' && !w.has(t.id) },
  { key: 'in_progress', label: 'In Progress', filter: (t, w) => t.status === 'in_progress' && !w.has(t.id) },
  { key: 'todo', label: 'Todo', filter: (t, w) => t.status === 'todo' && !w.has(t.id) },
  { key: 'done', label: 'Done', filter: (t, w) => t.status === 'done' && !w.has(t.id) },
  { key: 'canceled', label: 'Canceled', filter: (t, w) => t.status === 'canceled' && !w.has(t.id) },
];

export function TasksTab({ snapshot, onOpenFile, onOpenExternal }: TasksTabProps) {
  const waitingSet = new Set(snapshot.waitingTaskIds);
  const workersByTask = new Map<string, typeof snapshot.workers>();
  for (const w of snapshot.workers) {
    const list = workersByTask.get(w.taskId) || [];
    list.push(w);
    workersByTask.set(w.taskId, list);
  }

  if (snapshot.tasks.length === 0) {
    return (
      <div className="ws-empty">
        <p style={{ margin: '0 0 6px', fontWeight: 500 }}>No tasks yet</p>
        <p style={{ margin: 0 }}>
          Ask the Orchestrator in the main chat to decompose your goal with <code className="ws-mono">/workstream</code>.
        </p>
      </div>
    );
  }

  const renderTaskCard = (task: TaskRecord) => {
    const taskWorkers = workersByTask.get(task.id) || [];
    const latestWorker = taskWorkers[0];
    const planLink = task.links.find((l) => 'document' in l && l.document.label === 'plan.md') as
      | { document: { path: string; label?: string } }
      | undefined;
    const planAbsPath = planLink
      ? `${snapshot.state.workstreamDir}/${planLink.document.path}`
      : `${snapshot.state.workstreamDir}/tasks/${task.id}/plan.md`;

    return (
      <div key={task.id} className={`ws-card ${task.parentTaskId ? 'subtask' : ''}`}>
        <div className="ws-card-row">
          <div style={{ minWidth: 0 }}>
            <div className="ws-card-title">
              <span className="ws-mono" style={{ color: 'var(--text-tertiary)', marginRight: 6 }}>
                {task.id}
              </span>
              {task.title}
            </div>
            {task.notes && (
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                {task.notes}
              </div>
            )}
          </div>
          <button
            className="ws-btn ws-btn-sm"
            onClick={() => onOpenFile(planAbsPath)}
            title="Open plan.md in side pane"
          >
            plan.md
          </button>
        </div>

        <div className="ws-card-meta">
          {task.parentTaskId && <span className="ws-badge">↳ {task.parentTaskId}</span>}
          {task.priority && <span className="ws-badge">{task.priority}</span>}
          {task.stage && <span className="ws-badge info">{task.stage}</span>}
          {task.githubIssue && (
            <button
              className="ws-chip"
              onClick={() => onOpenExternal(task.githubIssue!.url)}
              title="Open GitHub Issue (Rail synced)"
            >
              GH #{task.githubIssue.number}
            </button>
          )}
          {latestWorker && (
            <span className="ws-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span className={`ws-dot ${latestWorker.status}`} />
              {latestWorker.provider} · {latestWorker.status}
            </span>
          )}
          {task.links
            .filter((l): l is { pr_url: string } => 'pr_url' in l)
            .map((l) => (
              <button key={l.pr_url} className="ws-chip" onClick={() => onOpenExternal(l.pr_url)}>
                PR
              </button>
            ))}
        </div>
      </div>
    );
  };

  return (
    <div>
      {GROUPS.map((group) => {
        const items = snapshot.tasks.filter((t) => group.filter(t, waitingSet));
        if (items.length === 0) return null;
        return (
          <div key={group.key} className="ws-section">
            <div className="ws-section-title">
              <span>{group.label}</span>
              <span>{items.length}</span>
            </div>
            {items.map(renderTaskCard)}
          </div>
        );
      })}
    </div>
  );
}
