import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { TaskRecord, TaskStatus, WorkerRunMeta, WorkstreamSnapshot } from '../types';
import { WorkerTitle } from './WorkerIdentity';
import { useI18n, type MessageKey } from '../i18n';
import {
  AgentBrandIcon,
  IconAgents,
  IconChevron,
  IconChevronDown,
  IconCheck,
  IconFile,
  IconFilter,
  IconIssue,
  IconPr,
  IconPriorityBars,
  IconRefresh,
  IconSearch,
  IconStatus,
} from './Icons';
import {
  UNASSIGNED_AGENT_ID,
  STATUS_FILTER_ORDER,
  computeAgentCounts,
  computeStatusCounts,
  countActiveFilters,
  filterAndSortTasks,
  getTaskAgentIds,
  listFilterableAgents,
  type TaskSortDirection,
  type TaskSortField,
} from '../utils/task-filter';

interface TasksTabProps {
  snapshot: WorkstreamSnapshot;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onOpenAgentSession: (worker: WorkerRunMeta) => void;
  onUpdateTaskStatus: (taskId: string, status: TaskStatus) => void;
  githubSyncing?: boolean;
}

type FilterView = 'root' | 'agent' | 'ordering';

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

function Checkbox({ checked }: { checked: boolean }) {
  return (
    <span className={`ws-filter-check ${checked ? 'checked' : ''}`}>
      {checked && <IconCheck />}
    </span>
  );
}

export function TaskSessionRow({
  worker,
  onOpen,
}: {
  worker: WorkerRunMeta;
  onOpen: (worker: WorkerRunMeta) => void;
}) {
  return (
    <button type="button" className="ws-entity-item ws-task-session" onClick={() => onOpen(worker)}>
      <AgentBrandIcon
        provider={worker.provider}
        running={worker.status === 'running'}
        statusDot={worker.status === 'waiting' ? 'waiting' : worker.status === 'failed' ? 'failed' : null}
        size={19}
      />
      <span className="ws-agent-line1">
        <WorkerTitle worker={worker} />
      </span>
    </button>
  );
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
  const [showFilter, setShowFilter] = useState(false);
  const [filterView, setFilterView] = useState<FilterView>('root');
  const [filterSearch, setFilterSearch] = useState('');
  const [agentSearch, setAgentSearch] = useState('');
  const [selectedStatuses, setSelectedStatuses] = useState<TaskStatus[]>([]);
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>([]);
  const [sortField, setSortField] = useState<TaskSortField>('updatedAt');
  const [sortDirection, setSortDirection] = useState<TaskSortDirection>('desc');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showAllEntities, setShowAllEntities] = useState<Record<string, boolean>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [pickerTaskId, setPickerTaskId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TaskStatus | null>(null);

  const filterWrapRef = useRef<HTMLDivElement | null>(null);

  const waitingSet = useMemo(() => new Set(snapshot.waitingTaskIds), [snapshot.waitingTaskIds]);
  const taskById = useMemo(() => {
    const map = new Map<string, TaskRecord>();
    for (const t of snapshot.tasks) map.set(t.id, t);
    return map;
  }, [snapshot.tasks]);

  const workersById = useMemo(
    () => new Map(snapshot.workers.map((w) => [w.workerId, w])),
    [snapshot.workers]
  );
  const workersByTask = useMemo(() => {
    const map = new Map<string, WorkerRunMeta[]>();
    for (const w of snapshot.workers) {
      const arr = map.get(w.taskId) || [];
      arr.push(w);
      map.set(w.taskId, arr);
    }
    return map;
  }, [snapshot.workers]);

  const filterState = useMemo(
    () => ({
      statuses: selectedStatuses,
      agentIds: selectedAgentIds,
      sortField,
      sortDirection,
      query,
    }),
    [selectedStatuses, selectedAgentIds, sortField, sortDirection, query]
  );

  const filteredTasks = useMemo(
    () => filterAndSortTasks(snapshot.tasks, workersByTask, filterState),
    [snapshot.tasks, workersByTask, filterState]
  );

  const activeFilterCount = useMemo(
    () => countActiveFilters({ statuses: selectedStatuses, agentIds: selectedAgentIds }),
    [selectedStatuses, selectedAgentIds]
  );

  const statusCounts = useMemo(
    () =>
      computeStatusCounts(snapshot.tasks, workersByTask, {
        agentIds: selectedAgentIds,
        query: filterSearch || query,
      }),
    [snapshot.tasks, workersByTask, selectedAgentIds, filterSearch, query]
  );

  const agentCounts = useMemo(
    () =>
      computeAgentCounts(snapshot.tasks, workersByTask, {
        statuses: selectedStatuses,
        query: agentSearch || query,
      }),
    [snapshot.tasks, workersByTask, selectedStatuses, agentSearch, query]
  );

  const filterableAgents = useMemo(
    () => listFilterableAgents(snapshot.workers, agentCounts.byWorkerId, selectedAgentIds),
    [snapshot.workers, agentCounts.byWorkerId, selectedAgentIds]
  );

  const orderingSummary = useMemo(() => {
    const fieldLabel =
      sortField === 'createdAt' ? t('tasks.order.created') : t('tasks.order.updated');
    const dirLabel =
      sortDirection === 'desc' ? t('tasks.order.newest') : t('tasks.order.oldest');
    const arrow = sortDirection === 'desc' ? '↓' : '↑';
    return `${fieldLabel} ${arrow}`;
  }, [sortField, sortDirection, t]);

  const closeFilter = () => {
    setShowFilter(false);
    setFilterView('root');
    setFilterSearch('');
    setAgentSearch('');
  };

  // Outside-click + Escape handling while the popover is open.
  useEffect(() => {
    if (!showFilter) return;
    const onMouseDown = (e: MouseEvent) => {
      if (filterWrapRef.current && !filterWrapRef.current.contains(e.target as Node)) {
        closeFilter();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (filterView !== 'root') {
        setFilterView('root');
      } else {
        closeFilter();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showFilter, filterView]);

  const toggleStatus = (st: TaskStatus) => {
    setSelectedStatuses((prev) =>
      prev.includes(st) ? prev.filter((s) => s !== st) : [...prev, st]
    );
  };

  const toggleAgent = (id: string) => {
    setSelectedAgentIds((prev) =>
      prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id]
    );
  };

  const clearFilters = () => {
    setSelectedStatuses([]);
    setSelectedAgentIds([]);
  };

  const fs = filterSearch.trim().toLowerCase();
  const statusRowsVisible = STATUS_FILTER_ORDER.filter((st) => {
    if (!fs) return true;
    const label = t(`tasks.status.${st}` as MessageKey).toLowerCase();
    return label.includes(fs) || st.replace('_', ' ').includes(fs);
  });
  const orderingVisible =
    !fs ||
    t('tasks.filter.ordering').toLowerCase().includes(fs) ||
    t('tasks.order.created').toLowerCase().includes(fs) ||
    t('tasks.order.updated').toLowerCase().includes(fs) ||
    t('tasks.order.newest').toLowerCase().includes(fs) ||
    t('tasks.order.oldest').toLowerCase().includes(fs);

  // Inline agent matches shown while typing in the root search box.
  const inlineAgentMatches = useMemo(() => {
    if (!fs) return [] as WorkerRunMeta[];
    return filterableAgents
      .filter((w) => {
        const title = (w.title || '').toLowerCase();
        const tid = (w.taskId || '').toLowerCase();
        const provider = (w.provider || '').toLowerCase();
        return title.includes(fs) || tid.includes(fs) || provider.includes(fs);
      })
      .slice(0, 6);
  }, [fs, filterableAgents]);

  const agentQuery = agentSearch.trim().toLowerCase();
  const visibleAgents = useMemo(() => {
    if (!agentQuery) return filterableAgents;
    return filterableAgents.filter((w) => {
      const title = (w.title || '').toLowerCase();
      const tid = (w.taskId || '').toLowerCase();
      const provider = (w.provider || '').toLowerCase();
      return title.includes(agentQuery) || tid.includes(agentQuery) || provider.includes(agentQuery);
    });
  }, [filterableAgents, agentQuery]);

  const showUnassignedRow =
    !agentQuery ||
    t('tasks.filter.unassigned').toLowerCase().includes(agentQuery) ||
    'unassigned'.includes(agentQuery);

  const renderFilterPopover = () => {
    if (!showFilter) return null;
    return (
      <div
        className="ws-filter-popover"
        onClick={(e) => e.stopPropagation()}
      >
        {filterView === 'root' && (
          <>
            <div className="ws-filter-search">
              <IconSearch />
              <input
                autoFocus
                value={filterSearch}
                onChange={(e) => setFilterSearch(e.target.value)}
                placeholder={t('tasks.filterByPlaceholder')}
              />
            </div>

            {statusRowsVisible.length > 0 && (
              <>
                <div className="ws-filter-section-label">{t('tasks.filterSection.status')}</div>
                {statusRowsVisible.map((st) => {
                  const checked = selectedStatuses.includes(st);
                  return (
                    <button
                      key={st}
                      className={`ws-filter-row ${checked ? 'selected' : ''}`}
                      onClick={() => toggleStatus(st)}
                    >
                      <Checkbox checked={checked} />
                      <span className="ws-filter-icon">
                        <IconStatus status={st} size={14} />
                      </span>
                      <span className="ws-filter-label">{t(`tasks.status.${st}` as MessageKey)}</span>
                      <span className="ws-filter-count-num">{statusCounts[st]}</span>
                    </button>
                  );
                })}
              </>
            )}

            {inlineAgentMatches.length > 0 && (
              <>
                <div className="ws-filter-divider" />
                <div className="ws-filter-section-label">{t('tasks.filterSection.agent')}</div>
                {inlineAgentMatches.map((w) => {
                  const checked = selectedAgentIds.includes(w.workerId);
                  const count = agentCounts.byWorkerId[w.workerId] || 0;
                  return (
                    <button
                      key={w.workerId}
                      className={`ws-filter-row ${checked ? 'selected' : ''}`}
                      onClick={() => toggleAgent(w.workerId)}
                    >
                      <Checkbox checked={checked} />
                      <span className="ws-filter-icon">
                        <AgentBrandIcon provider={w.provider} size={13} />
                      </span>
                      <span className="ws-filter-label" title={w.title}>
                        {w.title}
                      </span>
                      <span className="ws-filter-count-num">{count}</span>
                    </button>
                  );
                })}
              </>
            )}

            <div className="ws-filter-divider" />
            <button
              className="ws-filter-subhead"
              onClick={() => setFilterView('agent')}
            >
              <span className="ws-filter-icon">
                <IconAgents />
              </span>
              <span className="ws-filter-label">{t('tasks.filterSection.agent')}</span>
              {selectedAgentIds.length > 0 && (
                <span className="ws-filter-badge">{selectedAgentIds.length}</span>
              )}
              <IconChevron open={false} />
            </button>

            {orderingVisible && (
              <>
                <div className="ws-filter-divider" />
                <div className="ws-filter-section-label">{t('tasks.filterSection.show')}</div>
                <button
                  className="ws-filter-subhead"
                  onClick={() => setFilterView('ordering')}
                >
                  <span className="ws-filter-label">{t('tasks.filter.ordering')}</span>
                  <span className="ws-filter-value">{orderingSummary}</span>
                  <IconChevron open={false} />
                </button>
              </>
            )}

            {activeFilterCount > 0 && (
              <>
                <div className="ws-filter-divider" />
                <button className="ws-filter-clear" onClick={clearFilters}>
                  {t('tasks.filter.clear')}
                </button>
              </>
            )}
          </>
        )}

        {filterView === 'agent' && (
          <>
            <button
              className="ws-filter-subhead ws-filter-subhead-back"
              onClick={() => setFilterView('root')}
            >
              <span
                className="ws-filter-icon"
                style={{ transform: 'rotate(180deg)', display: 'inline-flex' }}
              >
                <IconChevron open={false} />
              </span>
              <span className="ws-filter-label">{t('tasks.filterSection.agent')}</span>
            </button>
            <div className="ws-filter-search">
              <IconSearch />
              <input
                autoFocus
                value={agentSearch}
                onChange={(e) => setAgentSearch(e.target.value)}
                placeholder={t('tasks.filterAgentsPlaceholder')}
              />
            </div>
            <div className="ws-filter-agent-list">
              {showUnassignedRow && (
                <>
                  <button
                    className={`ws-filter-row ${selectedAgentIds.includes(UNASSIGNED_AGENT_ID) ? 'selected' : ''}`}
                    onClick={() => toggleAgent(UNASSIGNED_AGENT_ID)}
                  >
                    <Checkbox checked={selectedAgentIds.includes(UNASSIGNED_AGENT_ID)} />
                    <span className="ws-filter-label">{t('tasks.filter.unassigned')}</span>
                    <span className="ws-filter-count-num">{agentCounts.unassigned}</span>
                  </button>
                  <div className="ws-filter-divider" />
                </>
              )}
              {visibleAgents.map((w) => {
                const checked = selectedAgentIds.includes(w.workerId);
                const count = agentCounts.byWorkerId[w.workerId] || 0;
                return (
                  <button
                    key={w.workerId}
                    className={`ws-filter-row ${checked ? 'selected' : ''}`}
                    onClick={() => toggleAgent(w.workerId)}
                  >
                    <Checkbox checked={checked} />
                    <span className="ws-filter-icon">
                      <AgentBrandIcon provider={w.provider} size={13} />
                    </span>
                    <span className="ws-filter-label ws-filter-agent-title" title={w.title}>
                      {w.title}
                    </span>
                    <span className="ws-filter-count-num">{count}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}

        {filterView === 'ordering' && (
          <>
            <button
              className="ws-filter-subhead ws-filter-subhead-back"
              onClick={() => setFilterView('root')}
            >
              <span
                className="ws-filter-icon"
                style={{ transform: 'rotate(180deg)', display: 'inline-flex' }}
              >
                <IconChevron open={false} />
              </span>
              <span className="ws-filter-label">{t('tasks.filter.ordering')}</span>
            </button>
            <button
              className={`ws-filter-row ${sortField === 'createdAt' ? 'selected' : ''}`}
              onClick={() => setSortField('createdAt')}
            >
              <span className="ws-filter-label">{t('tasks.order.created')}</span>
              {sortField === 'createdAt' && (
                <span className="ws-filter-icon">
                  <IconCheck />
                </span>
              )}
            </button>
            <button
              className={`ws-filter-row ${sortField === 'updatedAt' ? 'selected' : ''}`}
              onClick={() => setSortField('updatedAt')}
            >
              <span className="ws-filter-label">{t('tasks.order.updated')}</span>
              {sortField === 'updatedAt' && (
                <span className="ws-filter-icon">
                  <IconCheck />
                </span>
              )}
            </button>
            <div className="ws-filter-divider" />
            <button
              className={`ws-filter-row ${sortDirection === 'desc' ? 'selected' : ''}`}
              onClick={() => setSortDirection('desc')}
            >
              <span className="ws-filter-label">{t('tasks.order.newest')}</span>
              <span className="ws-filter-value">↓</span>
              {sortDirection === 'desc' && (
                <span className="ws-filter-icon">
                  <IconCheck />
                </span>
              )}
            </button>
            <button
              className={`ws-filter-row ${sortDirection === 'asc' ? 'selected' : ''}`}
              onClick={() => setSortDirection('asc')}
            >
              <span className="ws-filter-label">{t('tasks.order.oldest')}</span>
              <span className="ws-filter-value">↑</span>
              {sortDirection === 'asc' && (
                <span className="ws-filter-icon">
                  <IconCheck />
                </span>
              )}
            </button>
          </>
        )}
      </div>
    );
  };

  const renderStatusPopover = (task: TaskRecord) => (
    <div
      className="ws-popover"
      style={{ left: 0, right: 'auto', top: 22, width: 154 }}
      onClick={(e) => e.stopPropagation()}
    >
      {(['todo', 'in_progress', 'in_review', 'done', 'canceled'] as TaskStatus[]).map((opt) => (
        <button
          key={opt}
          className="ws-popover-item"
          style={{ padding: '5px 7px' }}
          onClick={() => {
            onUpdateTaskStatus(task.id, opt);
            setPickerTaskId(null);
          }}
        >
          <IconStatus status={opt} size={13} />
          <span className="ws-popover-title" style={{ flex: 1 }}>
            {t(`tasks.status.${opt}` as MessageKey)}
          </span>
          {task.status === opt && <span className="ws-popover-open">✓</span>}
        </button>
      ))}
    </div>
  );

  const renderEntityTree = (task: TaskRecord) => {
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

    for (const id of getTaskAgentIds(task, workersByTask)) {
      const worker = workersById.get(id);
      if (!worker) continue;
      entityItems.push(
        <TaskSessionRow key={`worker-${id}`} worker={worker} onOpen={onOpenAgentSession} />
      );
    }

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

  const dateField: 'createdAt' | 'updatedAt' = sortField === 'createdAt' ? 'createdAt' : 'updatedAt';

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}
      onClick={() => setPickerTaskId(null)}
    >
      <div className="ws-toolbar">
        <div ref={filterWrapRef} style={{ position: 'relative' }}>
          <button
            className={`ws-filter-btn ${activeFilterCount > 0 ? 'active' : ''}`}
            aria-expanded={showFilter}
            onClick={(e) => {
              e.stopPropagation();
              if (showFilter) {
                closeFilter();
              } else {
                setFilterView('root');
                setShowFilter(true);
              }
            }}
          >
            <IconFilter />
            {t('tasks.filter')}
            {activeFilterCount > 0 && (
              <span className="ws-filter-btn-badge">{activeFilterCount}</span>
            )}
          </button>
          {renderFilterPopover()}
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

      {snapshot.tasks.length === 0 ? (
        <div className="ws-empty">{t('tasks.empty')}</div>
      ) : filteredTasks.length === 0 ? (
        <div className="ws-empty-filtered">
          <span>{t('tasks.emptyFiltered')}</span>
          {activeFilterCount > 0 && (
            <button className="ws-filter-clear" onClick={clearFilters}>
              {t('tasks.filter.clear')}
            </button>
          )}
        </div>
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
                          <span className="ws-row-date">
                            {formatShortDate(task[dateField] || task.updatedAt, rawLocale)}
                          </span>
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
