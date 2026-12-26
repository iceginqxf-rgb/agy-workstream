import React, { useMemo, useState } from 'react';
import type { TaskRecord, TaskStatus, WorkerRunMeta, WorkstreamSnapshot } from '../types';
import { useI18n, type MessageKey } from '../i18n';
import {
  AgentBrandIcon,
  IconChevronDown,
  IconFile,
  IconFilter,
  IconIssue,
  IconPr,
  IconPriorityBars,
  IconRefresh,
  IconSearch,
  IconStatus,
} from './Icons';

interface TasksTabProps {
  snapshot: WorkstreamSnapshot;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onOpenAgentSession: (worker: WorkerRunMeta) => void;
  onUpdateTaskStatus: (taskId: string, status: TaskStatus) => void;
  githubSyncing?: boolean;
}

function getGroups(t: (key: MessageKey) => string): Array<{
  key: string;
  label: string;
  statusIcon: TaskStatus;
  waiting?: boolean;
  match: (t: TaskRecord, waiting: Set<string>) => boolean;
}> {
  return [
    { key: 'waiting', label: t('tasks.group.waiting'), statusIcon: 'in_review', waiting: true, match: (t, w) => w.has(t.id) },
    { key: 'in_review', label: t('tasks.status.in_review'), statusIcon: 'in_review', match: (t, w) => t.status === 'in_review' && !w.has(t.id) },
    { key: 'in_progress', label: t('tasks.status.in_progress'), statusIcon: 'in_progress', match: (t, w) => t.status === 'in_progress' && !w.has(t.id) },
    { key: 'todo', label: t('tasks.status.todo'), statusIcon: 'todo', match: (t, w) => t.status === 'todo' && !w.has(t.id) },
    { key: 'done', label: t('tasks.status.done'), statusIcon: 'done', match: (t, w) => t.status === 'done' && !w.has(t.id) },
    { key: 'canceled', label: t('tasks.status.canceled'), statusIcon: 'canceled', match: (t, w) => t.status === 'canceled' && !w.has(t.id) },
  ];
}

function getBoardCols(t: (key: MessageKey) => string): Array<{ status: TaskStatus; label: string }> {
  return [
    { status: 'todo', label: t('tasks.status.todo') },
    { status: 'in_progress', label: t('tasks.status.in_progress') },
    { status: 'in_review', label: t('tasks.status.in_review') },
    { status: 'done', label: t('tasks.status.done') },
  ];
}

function getAllStatuses(t: (key: MessageKey) => string): Array<{ status: TaskStatus; label: string }> {
  return [
    { status: 'todo', label: t('tasks.status.todo') },
    { status: 'in_progress', label: t('tasks.status.in_progress') },
    { status: 'in_review', label: t('tasks.status.in_review') },
    { status: 'done', label: t('tasks.status.done') },
    { status: 'canceled', label: t('tasks.status.canceled') },
  ];
}

function formatShortDate(iso: string, rawLocale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(rawLocale, { month: 'short', day: 'numeric' }).format(d);
  } catch {
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
}

function extractPrNumber(url: string): string {
  const m = /\/pull\/(\d+)/.exec(url);
  return m ? `#${m[1]}` : 'PR';
}

export function TasksTab({
  snapshot,
  onOpenFile,
  onOpenExternal,
  onOpenAgentSession,
  onUpdateTaskStatus,
  githubSyncing,
}: TasksTabProps) {
  const { t, rawLocale } = useI18n();
  const [view, setView] = useState<'list' | 'board'>('list');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [showFilter, setShowFilter] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showAllEntities, setShowAllEntities] = useState<Record<string, boolean>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [pickerTaskId, setPickerTaskId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TaskStatus | null>(null);

  const waitingSet = useMemo(() => new Set(snapshot.waitingTaskIds), [snapshot.waitingTaskIds]);
  const taskById = useMemo(() => {
    const map = new Map<string, TaskRecord>();
    for (const t of snapshot.tasks) map.set(t.id, t);
    return map;
  }, [snapshot.tasks]);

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

  const renderStatusPopover = (task: TaskRecord) => (
    <div
      className="ws-popover"
      style={{ left: 0, right: 'auto', top: 22, width: 154 }}
      onClick={(e) => e.stopPropagation()}
    >
      {getAllStatuses(t).map((opt) => (
        <button
          key={opt.status}
          className="ws-popover-item"
          style={{ padding: '5px 7px' }}
          onClick={() => {
            onUpdateTaskStatus(task.id, opt.status);
            setPickerTaskId(null);
          }}
        >
          <IconStatus status={opt.status} size={13} />
          <span className="ws-popover-title" style={{ flex: 1 }}>{opt.label}</span>
          {task.status === opt.status && <span className="ws-popover-open">✓</span>}
        </button>
      ))}
    </div>
  );

  const renderEntityTree = (task: TaskRecord) => {
    const taskWorkers = workersByTask.get(task.id) || [];
    const docLinks = task.links.filter(
      (l): l is { document: { path: string; label?: string } } => 'document' in l
    );
    const prLinks = task.links.filter((l): l is { pr_url: string } => 'pr_url' in l);
    const subTasks = snapshot.tasks.filter((s) => s.parentTaskId === task.id);

    const prState: 'OPEN' | 'MERGED' | 'CLOSED' =
      task.status === 'done' ? 'MERGED' : task.status === 'canceled' ? 'CLOSED' : 'OPEN';

    const entityItems: React.ReactNode[] = [];

    docLinks.forEach((d) => {
      const absPath = d.document.path.startsWith('/')
        ? d.document.path
        : `${snapshot.state.workstreamDir}/${d.document.path}`;
      entityItems.push(
        <button
          key={`doc-${d.document.path}`}
          className="ws-entity-item"
          onClick={() => onOpenFile(absPath)}
        >
          <IconFile />
          <span className="ws-entity-label">{d.document.label || d.document.path}</span>
        </button>
      );
    });

    if (task.githubIssue) {
      entityItems.push(
        <button
          key="issue"
          className="ws-entity-item"
          onClick={() => onOpenExternal(task.githubIssue!.url)}
        >
          <IconIssue />
          <span className="ws-entity-label">Issue #{task.githubIssue.number}</span>
        </button>
      );
    }

    prLinks.forEach((p) => {
      entityItems.push(
        <button
          key={`pr-${p.pr_url}`}
          className="ws-entity-item"
          onClick={() => onOpenExternal(p.pr_url)}
        >
          <IconPr state={prState} />
          <span className="ws-entity-label">PR {extractPrNumber(p.pr_url)}</span>
        </button>
      );
    });

    taskWorkers.forEach((w) => {
      entityItems.push(
        <button
          key={`worker-${w.workerId}`}
          className="ws-entity-item"
          onClick={() => onOpenAgentSession(w)}
        >
          <AgentBrandIcon
            provider={w.provider}
            running={w.status === 'running'}
            statusDot={
              w.status === 'waiting'
                ? 'waiting'
                : w.status === 'failed'
                  ? 'failed'
                  : null
            }
            size={14}
          />
          <span className="ws-entity-label">{w.title}</span>
        </button>
      );
    });

    subTasks.forEach((st) => {
      entityItems.push(
        <button
          key={`sub-${st.id}`}
          className="ws-entity-item"
          onClick={() => setExpanded((p) => ({ ...p, [st.id]: !p[st.id] }))}
        >
          <IconStatus status={st.status} waiting={waitingSet.has(st.id)} size={13} />
          <span className="ws-entity-label">
            {st.id} {st.title}
          </span>
        </button>
      );
    });

    const MAX_VISIBLE_ENTITIES = 4;
    const showAll = Boolean(showAllEntities[task.id]);
    const shouldCollapse = entityItems.length > MAX_VISIBLE_ENTITIES && !showAll;
    const visibleItems = shouldCollapse ? entityItems.slice(0, MAX_VISIBLE_ENTITIES) : entityItems;

    return (
      <div className="ws-entity-tree">
        {visibleItems}
        {entityItems.length > MAX_VISIBLE_ENTITIES && (
          <button
            className="ws-entity-more"
            onClick={() =>
              setShowAllEntities((p) => ({ ...p, [task.id]: !p[task.id] }))
            }
          >
            <IconChevronDown collapsed={!showAll} />
            <span>
              {showAll
                ? t('tasks.showLess')
                : t('tasks.showMore', { count: entityItems.length - MAX_VISIBLE_ENTITIES })}
            </span>
          </button>
        )}
      </div>
    );
  };

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}
      onClick={() => setPickerTaskId(null)}
    >
      <div className="ws-toolbar">
        <div style={{ position: 'relative' }}>
          <button
            className={`ws-filter-btn ${statusFilter !== 'all' ? 'active' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              setShowFilter((s) => !s);
            }}
          >
            <IconFilter />
            {t('tasks.filter')}
          </button>
          {showFilter && (
            <div
              className="ws-popover"
              style={{ left: 0, right: 'auto', width: 158 }}
              onClick={(e) => e.stopPropagation()}
            >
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
                    {st === 'all' ? t('tasks.allStatuses') : getAllStatuses(t).find(s => s.status === st)?.label || st.replace('_', ' ')}
                  </span>
                  {statusFilter === st && <span className="ws-popover-open">✓</span>}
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
            placeholder={t('tasks.searchPlaceholder')}
          />
        </div>

        <div className="ws-seg">
          <button className={view === 'list' ? 'active' : ''} onClick={() => setView('list')}>
            {t('tasks.list')}
          </button>
          <button className={view === 'board' ? 'active' : ''} onClick={() => setView('board')}>
            {t('tasks.board')}
          </button>
        </div>

        {githubSyncing && (
          <span
            className="ws-sync-indicator"
            title={t('tasks.syncing')}
            aria-label={t('tasks.syncing')}
          >
            <IconRefresh spin />
          </span>
        )}
      </div>

      {filteredTasks.length === 0 ? (
        <div className="ws-empty">{t('tasks.empty')}</div>
      ) : view === 'list' ? (
        <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 20 }}>
          {getGroups(t).map((group) => {
            const items = filteredTasks.filter((t) => group.match(t, waitingSet));
            if (items.length === 0) return null;
            const collapsed = Boolean(collapsedGroups[group.key]);
            return (
              <div key={group.key} style={{ marginBottom: 4 }}>
                <button
                  className="ws-task-group"
                  onClick={() => setCollapsedGroups((p) => ({ ...p, [group.key]: !p[group.key] }))}
                >
                  <IconStatus status={group.statusIcon} waiting={group.waiting} size={13} />
                  <span>{group.label}</span>
                  <span className="ws-task-group-count">{items.length}</span>
                  <span style={{ marginLeft: 'auto', opacity: 0.55 }}>
                    <IconChevronDown collapsed={collapsed} />
                  </span>
                </button>

                {!collapsed &&
                  items.map((task) => {
                    const isOpen = Boolean(expanded[task.id]);
                    const taskWorkers = workersByTask.get(task.id) || [];
                    const latestWorker = taskWorkers[0];
                    const isClosed = task.status === 'done' || task.status === 'canceled';
                    return (
                      <div key={task.id}>
                        <div
                          className={`ws-task-row ${isOpen ? 'expanded' : ''}`}
                          onClick={() => setExpanded((p) => ({ ...p, [task.id]: !p[task.id] }))}
                        >
                          <IconPriorityBars priority={task.priority} />
                          <span className="ws-task-id">{task.id}</span>
                          <div style={{ position: 'relative', display: 'inline-flex' }}>
                            <button
                              className="ws-status-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPickerTaskId((cur) => (cur === task.id ? null : task.id));
                              }}
                            >
                              <IconStatus status={task.status} waiting={waitingSet.has(task.id)} size={14} />
                            </button>
                            {pickerTaskId === task.id && renderStatusPopover(task)}
                          </div>
                          <span className={`ws-task-title ${isClosed ? 'closed' : ''}`}>
                            {task.title}
                          </span>
                          {latestWorker && (
                            <button
                              className="ws-agent-pill-mini"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenAgentSession(latestWorker);
                              }}
                            >
                              <AgentBrandIcon
                                provider={latestWorker.provider}
                                running={latestWorker.status === 'running'}
                                statusDot={latestWorker.status === 'waiting' ? 'waiting' : null}
                                size={12}
                              />
                              <span>{latestWorker.provider}</span>
                            </button>
                          )}
                          {task.githubIssue && (
                            <span className="ws-row-date">#{task.githubIssue.number}</span>
                          )}
                          <span className="ws-row-date">{formatShortDate(task.updatedAt, rawLocale)}</span>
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
          {getBoardCols(t).map((col) => {
            const items = filteredTasks.filter((t) => t.status === col.status);
            const isDragOver = dragOverCol === col.status;
            return (
              <div
                key={col.status}
                className={`ws-board-col ${isDragOver ? 'drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragOverCol !== col.status) setDragOverCol(col.status);
                }}
                onDragLeave={() => {
                  if (dragOverCol === col.status) setDragOverCol(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const taskId = e.dataTransfer.getData('text/plain');
                  setDragOverCol(null);
                  setDraggingId(null);
                  if (taskId && taskById.get(taskId)?.status !== col.status) {
                    onUpdateTaskStatus(taskId, col.status);
                  }
                }}
              >
                <div className="ws-board-col-head">
                  <IconStatus status={col.status} size={14} />
                  <span>{col.label}</span>
                  <span className="ws-task-group-count">{items.length}</span>
                </div>

                <div className="ws-board-col-list">
                  {items.map((task) => {
                    const parent = task.parentTaskId ? taskById.get(task.parentTaskId) : undefined;
                    const latestWorker = (workersByTask.get(task.id) || [])[0];
                    const prLink = task.links.find((l): l is { pr_url: string } => 'pr_url' in l);
                    return (
                      <div
                        key={task.id}
                        draggable
                        onDragStart={(e) => {
                          setDraggingId(task.id);
                          e.dataTransfer.setData('text/plain', task.id);
                        }}
                        onDragEnd={() => {
                          setDraggingId(null);
                          setDragOverCol(null);
                        }}
                        className={`ws-board-card ${draggingId === task.id ? 'dragging' : ''}`}
                        onClick={() => {
                          if (latestWorker) onOpenAgentSession(latestWorker);
                        }}
                      >
                        {parent && (
                          <div className="ws-board-breadcrumb">
                            {parent.id} › {parent.title}
                          </div>
                        )}
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7 }}>
                          <div style={{ position: 'relative', marginTop: 1.5 }}>
                            <button
                              className="ws-status-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPickerTaskId((cur) => (cur === task.id ? null : task.id));
                              }}
                            >
                              <IconStatus status={task.status} waiting={waitingSet.has(task.id)} size={14} />
                            </button>
                            {pickerTaskId === task.id && renderStatusPopover(task)}
                          </div>
                          <div
                            style={{
                              fontSize: 13,
                              fontWeight: 500,
                              lineHeight: 1.38,
                              color: 'var(--text-primary)',
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            {task.title}
                          </div>
                        </div>

                        <div className="ws-board-card-chips">
                          <IconPriorityBars priority={task.priority} />
                          <span className="ws-task-id">
                            {task.githubIssue ? `#${task.githubIssue.number}` : task.id}
                          </span>
                          {latestWorker && (
                            <button
                              className="ws-agent-pill-mini"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenAgentSession(latestWorker);
                              }}
                            >
                              <AgentBrandIcon
                                provider={latestWorker.provider}
                                running={latestWorker.status === 'running'}
                                statusDot={latestWorker.status === 'waiting' ? 'waiting' : null}
                                size={12}
                              />
                              <span>{latestWorker.provider}</span>
                            </button>
                          )}
                          {prLink && (
                            <button
                              className="ws-agent-pill-mini"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenExternal(prLink.pr_url);
                              }}
                            >
                              <IconPr state="OPEN" />
                              <span>{extractPrNumber(prLink.pr_url)}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
