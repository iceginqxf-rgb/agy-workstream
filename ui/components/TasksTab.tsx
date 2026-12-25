import React, { useMemo, useState } from 'react';
import type { TaskRecord, TaskStatus, WorkerRunMeta, WorkstreamSnapshot } from '../types';
import {
  IconAgents,
  IconChevronDown,
  IconFile,
  IconFilter,
  IconIssue,
  IconPr,
  IconSearch,
  IconStatus,
} from './Icons';

interface TasksTabProps {
  snapshot: WorkstreamSnapshot;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onOpenAgentSession: (worker: WorkerRunMeta) => void;
  onUpdateTaskStatus: (taskId: string, status: TaskStatus) => void;
}

const GROUPS: Array<{
  key: string;
  label: string;
  statusIcon: TaskStatus;
  waiting?: boolean;
  match: (t: TaskRecord, waiting: Set<string>) => boolean;
}> = [
  { key: 'waiting', label: 'Waiting on you', statusIcon: 'in_review', waiting: true, match: (t, w) => w.has(t.id) },
  { key: 'in_review', label: 'In Review', statusIcon: 'in_review', match: (t, w) => t.status === 'in_review' && !w.has(t.id) },
  { key: 'in_progress', label: 'In Progress', statusIcon: 'in_progress', match: (t, w) => t.status === 'in_progress' && !w.has(t.id) },
  { key: 'todo', label: 'Todo', statusIcon: 'todo', match: (t, w) => t.status === 'todo' && !w.has(t.id) },
  { key: 'done', label: 'Done', statusIcon: 'done', match: (t, w) => t.status === 'done' && !w.has(t.id) },
  { key: 'canceled', label: 'Canceled', statusIcon: 'canceled', match: (t, w) => t.status === 'canceled' && !w.has(t.id) },
];

const BOARD_COLS: Array<{ status: TaskStatus; label: string }> = [
  { status: 'todo', label: 'Todo' },
  { status: 'in_progress', label: 'In Progress' },
  { status: 'in_review', label: 'In Review' },
  { status: 'done', label: 'Done' },
];

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function extractPrNumber(url: string): string {
  const m = /\/pull\/(\d+)/.exec(url);
  return m ? `PR #${m[1]}` : 'PR';
}

export function TasksTab({
  snapshot,
  onOpenFile,
  onOpenExternal,
  onOpenAgentSession,
  onUpdateTaskStatus,
}: TasksTabProps) {
  const [view, setView] = useState<'list' | 'board'>('list');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [showFilter, setShowFilter] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const waitingSet = useMemo(() => new Set(snapshot.waitingTaskIds), [snapshot.waitingTaskIds]);
  const workersByTask = useMemo(() => {
    const map = new Map<string, WorkerRunMeta[]>();
    for (const w of snapshot.workers) {
      const arr = map.get(w.taskId) || [];
      arr.push(w);
      map.set(w.taskId, arr);
    }
    return map;
  }, [snapshot.workers]);

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snapshot.tasks.filter((t) => {
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (!q) return true;
      return (
        t.id.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        (t.notes || '').toLowerCase().includes(q)
      );
    });
  }, [snapshot.tasks, query, statusFilter]);

  const toggleExpand = (taskId: string) => {
    setExpanded((prev) => ({ ...prev, [taskId]: !prev[taskId] }));
  };

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderEntityTree = (task: TaskRecord) => {
    const taskWorkers = workersByTask.get(task.id) || [];
    const docLinks = task.links.filter(
      (l): l is { document: { path: string; label?: string } } => 'document' in l
    );
    const prLinks = task.links.filter((l): l is { pr_url: string } => 'pr_url' in l);
    const subTasks = snapshot.tasks.filter((s) => s.parentTaskId === task.id);

    return (
      <div className="ws-entity-tree">
        {docLinks.map((d) => {
          const absPath = d.document.path.startsWith('/')
            ? d.document.path
            : `${snapshot.state.workstreamDir}/${d.document.path}`;
          return (
            <button
              key={d.document.path}
              className="ws-entity-item"
              onClick={() => onOpenFile(absPath)}
              title={`Open ${d.document.path}`}
            >
              <IconFile />
              <span className="ws-entity-label">{d.document.label || d.document.path}</span>
            </button>
          );
        })}

        {task.githubIssue && (
          <button
            className="ws-entity-item"
            onClick={() => onOpenExternal(task.githubIssue!.url)}
            title="Open GitHub Issue (Rail synced)"
          >
            <IconIssue />
            <span className="ws-entity-label">Issue #{task.githubIssue.number}</span>
          </button>
        )}

        {prLinks.map((p) => (
          <button
            key={p.pr_url}
            className="ws-entity-item"
            onClick={() => onOpenExternal(p.pr_url)}
            title="Open Pull Request"
          >
            <IconPr state="OPEN" />
            <span className="ws-entity-label">{extractPrNumber(p.pr_url)}</span>
          </button>
        ))}

        {taskWorkers.map((w) => (
          <button
            key={w.workerId}
            className="ws-entity-item"
            onClick={() => onOpenAgentSession(w)}
            title="Open Agent session tab"
          >
            <IconAgents />
            <span className="ws-entity-label">{w.title}</span>
            <span className={`ws-dot ${w.status}`} />
          </button>
        ))}

        {subTasks.map((st) => (
          <button
            key={st.id}
            className="ws-entity-item"
            onClick={() => toggleExpand(st.id)}
          >
            <IconStatus status={st.status} waiting={waitingSet.has(st.id)} />
            <span className="ws-entity-label">
              {st.id} {st.title}
            </span>
          </button>
        ))}
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className="ws-toolbar">
        <div style={{ position: 'relative' }}>
          <button
            className={`ws-filter-btn ${statusFilter !== 'all' ? 'active' : ''}`}
            onClick={() => setShowFilter((s) => !s)}
          >
            <IconFilter />
            Filter
          </button>
          {showFilter && (
            <div className="ws-popover" style={{ left: 0, right: 'auto', width: 170 }}>
              {['all', 'todo', 'in_progress', 'in_review', 'done', 'canceled'].map((st) => (
                <button
                  key={st}
                  className="ws-popover-item"
                  style={{ padding: '5px 8px' }}
                  onClick={() => {
                    setStatusFilter(st);
                    setShowFilter(false);
                  }}
                >
                  <span className="ws-popover-title" style={{ flex: 1 }}>
                    {st === 'all' ? 'All statuses' : st.replace('_', ' ')}
                  </span>
                  {statusFilter === st && <span className="ws-popover-open">ON</span>}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="ws-search-box">
          <IconSearch />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tasks..."
          />
        </div>

        <div className="ws-seg">
          <button className={view === 'list' ? 'active' : ''} onClick={() => setView('list')}>
            List
          </button>
          <button className={view === 'board' ? 'active' : ''} onClick={() => setView('board')}>
            Board
          </button>
        </div>
      </div>

      {filteredTasks.length === 0 ? (
        <div className="ws-empty">
          <p style={{ margin: '0 0 6px', fontWeight: 500 }}>No matching tasks</p>
          <p style={{ margin: 0 }}>
            Ask the Orchestrator in the main chat to decompose your goal with <code className="ws-mono">/workstream</code>.
          </p>
        </div>
      ) : view === 'list' ? (
        <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 20 }}>
          {GROUPS.map((group) => {
            const items = filteredTasks.filter((t) => group.match(t, waitingSet));
            if (items.length === 0) return null;
            const collapsed = Boolean(collapsedGroups[group.key]);
            return (
              <div key={group.key} style={{ marginBottom: 4 }}>
                <button className="ws-group-header" onClick={() => toggleGroup(group.key)}>
                  <IconStatus status={group.statusIcon} waiting={group.waiting} />
                  <span>{group.label}</span>
                  <span className="ws-group-count">{items.length}</span>
                  <span style={{ marginLeft: 'auto', opacity: 0.6 }}>
                    <IconChevronDown />
                  </span>
                </button>
                {!collapsed &&
                  items.map((task) => {
                    const isOpen = Boolean(expanded[task.id]);
                    const taskWorkers = workersByTask.get(task.id) || [];
                    const entityCount =
                      task.links.length +
                      (task.githubIssue ? 1 : 0) +
                      taskWorkers.length;
                    return (
                      <div key={task.id}>
                        <div
                          className={`ws-task-row ${isOpen ? 'expanded' : ''}`}
                          onClick={() => toggleExpand(task.id)}
                          title={`${task.id}: ${task.title}`}
                        >
                          <IconStatus status={task.status} waiting={waitingSet.has(task.id)} />
                          <span className="ws-task-id">{task.id}</span>
                          <span className="ws-task-title">{task.title}</span>
                          {entityCount > 0 && (
                            <span className="ws-pill-mini">+{entityCount}</span>
                          )}
                          <span className="ws-row-date">{formatShortDate(task.updatedAt)}</span>
                        </div>
                        {isOpen && renderEntityTree(task)}
                      </div>
                    );
                  })}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="ws-board">
          {BOARD_COLS.map((col) => {
            const items = filteredTasks.filter((t) => t.status === col.status);
            return (
              <div key={col.status} className="ws-board-col">
                <div className="ws-board-col-head">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <IconStatus status={col.status} />
                    {col.label}
                  </span>
                  <span className="ws-group-count">{items.length}</span>
                </div>
                {items.map((task) => {
                  const latestWorker = (workersByTask.get(task.id) || [])[0];
                  return (
                    <div key={task.id} className="ws-board-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <span className="ws-task-id">{task.id}</span>
                        {task.githubIssue && (
                          <button
                            className="ws-chip"
                            onClick={() => onOpenExternal(task.githubIssue!.url)}
                          >
                            #{task.githubIssue.number}
                          </button>
                        )}
                      </div>
                      <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 6 }}>
                        {task.title}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 5 }}>
                        {latestWorker ? (
                          <button
                            className="ws-chip"
                            onClick={() => onOpenAgentSession(latestWorker)}
                          >
                            <span className={`ws-dot ${latestWorker.status}`} />
                            {latestWorker.provider}
                          </button>
                        ) : (
                          <span />
                        )}
                        <select
                          className="ws-select"
                          style={{ width: 'auto', padding: '2px 5px', fontSize: 10.5 }}
                          value={task.status}
                          onChange={(e) => onUpdateTaskStatus(task.id, e.target.value as TaskStatus)}
                        >
                          <option value="todo">Todo</option>
                          <option value="in_progress">In Progress</option>
                          <option value="in_review">In Review</option>
                          <option value="done">Done</option>
                          <option value="canceled">Canceled</option>
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
