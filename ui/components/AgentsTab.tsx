import React, { useEffect, useMemo, useState } from 'react';
import type { WorkerRunMeta, WorkstreamSnapshot } from '../types';
import { useI18n, type MessageKey } from '../i18n';
import { AgentBrandIcon, IconChevronDown, IconPr, IconSearch } from './Icons';
import { canonicalWorkerRole, stripDuplicatedRolePrefix, workerRoleLabelKey } from '../utils/worker-roles';

interface AgentsTabProps {
  snapshot: WorkstreamSnapshot;
  onOpenSession: (worker: WorkerRunMeta) => void;
  onInterrupt: (workerId: string) => void;
  onNotifyOrchestrator: (worker: WorkerRunMeta) => void;
  onArchiveWorker: (workerId: string, archived: boolean) => void;
  onOpenSettings?: () => void;
}

function relativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 14) return `${day}d`;
  return `${Math.floor(day / 7)}w`;
}

export type TimeWindow = 'all' | '1h' | '4h' | '8h' | '1d' | '2d' | '7d';

type FilterGroup = 'idle' | 'archived';

const HOUR_MS = 3_600_000;

const TIME_WINDOW_CUTOFFS: Record<Exclude<TimeWindow, 'all'>, number> = {
  '1h': HOUR_MS,
  '4h': 4 * HOUR_MS,
  '8h': 8 * HOUR_MS,
  '1d': 24 * HOUR_MS,
  '2d': 48 * HOUR_MS,
  '7d': 7 * 24 * HOUR_MS,
};

const TIME_WINDOW_LABEL_KEYS: Record<TimeWindow, MessageKey> = {
  all: 'agents.window.all',
  '1h': 'agents.window.1h',
  '4h': 'agents.window.4h',
  '8h': 'agents.window.8h',
  '1d': 'agents.window.1d',
  '2d': 'agents.window.2d',
  '7d': 'agents.window.7d',
};

function timeWindowLabel(window: TimeWindow, t: (key: MessageKey) => string): string {
  return t(TIME_WINDOW_LABEL_KEYS[window]);
}

const TIME_WINDOW_OPTIONS: TimeWindow[] = [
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
  const isWaitingRaw = (w: WorkerRunMeta) =>
    w.status === 'waiting' ||
    waitingTaskSet.has(w.taskId) ||
    ((w.status === 'completed' || w.status === 'failed') && !w.orchestratorNotified);

  const isEffectivelyArchived = (w: WorkerRunMeta): boolean => {
    if (w.archived === true) return true;
    if (w.archived === false) return false;
    const taskStatus = taskStatusMap.get(w.taskId);
    return (
      w.status !== 'running' &&
      w.status !== 'pending' &&
      !isWaitingRaw(w) &&
      (taskStatus === 'done' || taskStatus === 'canceled')
    );
  };

  const waiting = workers.filter((w) => !isEffectivelyArchived(w) && isWaitingRaw(w));
  const running = workers.filter(
    (w) =>
      !isEffectivelyArchived(w) &&
      !isWaitingRaw(w) &&
      (w.status === 'running' || w.status === 'pending')
  );
  const idleAll = workers.filter(
    (w) =>
      !isEffectivelyArchived(w) &&
      !isWaitingRaw(w) &&
      w.status !== 'running' &&
      w.status !== 'pending'
  );
  const idle = idleAll.filter((w) => matchesTimeWindow(w, idleWindow));
  const archivedAll = workers.filter((w) => isEffectivelyArchived(w));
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

interface TimeWindowFilterProps {
  value: TimeWindow;
  open: boolean;
  onToggle: () => void;
  onSelect: (next: TimeWindow) => void;
}

// Reusable Factory-style time-window filter for the Idle and Archived group
// headers. Clicks inside stop propagating so they never collapse the group or
// trigger the root outside-click closer.
export function TimeWindowFilter({ value, open, onToggle, onSelect }: TimeWindowFilterProps) {
  const { t } = useI18n();
  return (
    <div className="ws-idle-filter">
      <button
        type="button"
        className="ws-idle-filter-btn"
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <svg
          width={11}
          height={11}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.45}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="5.6" />
          <path d="M8 4.6V8l2.4 1.6" />
        </svg>
        {timeWindowLabel(value, t)}
        <svg
          width={9}
          height={9}
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 4.5l3 3 3-3" />
        </svg>
      </button>
      {open && (
        <div
          className="ws-popover ws-idle-filter-menu"
          role="menu"
          onClick={(e) => e.stopPropagation()}
        >
          {TIME_WINDOW_OPTIONS.map((opt) => (
            <button
              key={opt}
              className="ws-popover-item ws-idle-filter-item"
              role="menuitem"
              onClick={() => onSelect(opt)}
            >
              <span className="ws-popover-title">{timeWindowLabel(opt, t)}</span>
              {opt === value && (
                <svg
                  width={12}
                  height={12}
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  style={{ flexShrink: 0 }}
                >
                  <path d="M3.2 8.4l3 3L12.8 4.8" />
                </svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function AgentsTab({
  snapshot,
  onOpenSession,
  onInterrupt,
  onNotifyOrchestrator,
  onArchiveWorker,
  onOpenSettings,
}: AgentsTabProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ archived: true });
  const [menuId, setMenuId] = useState<string | null>(null);
  const [idleWindow, setIdleWindow] = useState<TimeWindow>('all');
  const [archivedWindow, setArchivedWindow] = useState<TimeWindow>('all');
  const [openFilterGroup, setOpenFilterGroup] = useState<FilterGroup | null>(null);

  useEffect(() => {
    if (!openFilterGroup) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenFilterGroup(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openFilterGroup]);

  const taskStatusMap = useMemo(
    () => new Map(snapshot.tasks.map((t) => [t.id, t.status])),
    [snapshot.tasks]
  );

  const taskPrMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const t of snapshot.tasks) {
      const nums = t.links
        .filter((l): l is { pr_url: string } => 'pr_url' in l)
        .map((l) => {
          const m = /\/pull\/(\d+)/.exec(l.pr_url);
          return m ? `#${m[1]}` : null;
        })
        .filter((x): x is string => Boolean(x));
      if (nums.length > 0) map.set(t.id, nums);
    }
    return map;
  }, [snapshot.tasks]);

  const waitingTaskSet = useMemo(() => {
    const s = new Set<string>();
    for (const q of snapshot.pendingQuestions) {
      if (q.status === 'pending' && q.taskId) s.add(q.taskId);
    }
    return s;
  }, [snapshot.pendingQuestions]);

  const groupsMemo = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = snapshot.workers.filter((w) => {
      if (!q) return true;
      return (
        w.title.toLowerCase().includes(q) ||
        w.taskId.toLowerCase().includes(q) ||
        w.provider.toLowerCase().includes(q) ||
        w.model.toLowerCase().includes(q)
      );
    });
    return computeAgentGroups(list, taskStatusMap, waitingTaskSet, idleWindow, archivedWindow, t);
  }, [
    snapshot.workers,
    query,
    waitingTaskSet,
    taskStatusMap,
    idleWindow,
    archivedWindow,
    t,
  ]);

  const { groups, idleAllCount, archivedAllCount } = groupsMemo;

  // Local predicate for the per-row Archive/Unarchive menu. Mirrors the
  // bucketing rule in computeAgentGroups: explicit archived flags win,
  // undefined falls back to terminal task status + non-running worker.
  const isWaitingRaw = (w: WorkerRunMeta) =>
    w.status === 'waiting' ||
    waitingTaskSet.has(w.taskId) ||
    ((w.status === 'completed' || w.status === 'failed') && !w.orchestratorNotified);

  const isEffectivelyArchived = (w: WorkerRunMeta): boolean => {
    if (w.archived === true) return true;
    if (w.archived === false) return false;
    const taskStatus = taskStatusMap.get(w.taskId);
    return (
      w.status !== 'running' &&
      w.status !== 'pending' &&
      !isWaitingRaw(w) &&
      (taskStatus === 'done' || taskStatus === 'canceled')
    );
  };

  const handleFilterToggle = (groupKey: FilterGroup) =>
    setOpenFilterGroup((cur) => (cur === groupKey ? null : groupKey));

  const handleFilterSelect = (groupKey: FilterGroup, next: TimeWindow) => {
    if (groupKey === 'idle') setIdleWindow(next);
    else setArchivedWindow(next);
    // Uncollapse so freshly filtered results are immediately visible.
    setCollapsed((p) => ({ ...p, [groupKey]: false }));
    setOpenFilterGroup(null);
  };

  const EMPTY_BY_GROUP: Record<FilterGroup, MessageKey> = {
    idle: 'agents.empty.idle',
    archived: 'agents.empty.archived',
  };

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}
      onClick={() => {
        setMenuId(null);
        setOpenFilterGroup(null);
      }}
    >
      <div className="ws-toolbar">
        <div className="ws-search-box">
          <IconSearch />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('agents.searchPlaceholder')}
          />
        </div>
      </div>

      {groups.length === 0 ? (
        <div className="ws-empty">{t('agents.empty')}</div>
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 20 }}>
          {groups.map((group) => {
            const isCollapsed = Boolean(collapsed[group.key]);
            return (
              <div key={group.key}>
                <div className="ws-hairline-head-wrap">
                  <button
                    className="ws-hairline-head"
                    onClick={() => setCollapsed((p) => ({ ...p, [group.key]: !p[group.key] }))}
                  >
                    <span>{group.label}</span>
                    <IconChevronDown collapsed={isCollapsed} />
                    <span className="ws-hairline-count">{group.items.length}</span>
                    <span className="ws-hairline-rule" />
                  </button>
                  {(group.key === 'idle' || group.key === 'archived') && (
                    <TimeWindowFilter
                      value={group.key === 'idle' ? idleWindow : archivedWindow}
                      open={openFilterGroup === group.key}
                      onToggle={() => handleFilterToggle(group.key as FilterGroup)}
                      onSelect={(next) => handleFilterSelect(group.key as FilterGroup, next)}
                    />
                  )}
                </div>

                {!isCollapsed &&
                  group.items.length === 0 &&
                  (group.key === 'idle' || group.key === 'archived') &&
                  ((group.key === 'idle' && idleAllCount > 0) ||
                    (group.key === 'archived' && archivedAllCount > 0)) && (
                    <div className="ws-idle-empty">{t(EMPTY_BY_GROUP[group.key as FilterGroup])}</div>
                  )}

                {!isCollapsed &&
                  group.items.map((w) => {
                    const prs = taskPrMap.get(w.taskId) || [];
                    const dot =
                      group.key === 'waiting'
                        ? ('waiting' as const)
                        : w.status === 'failed'
                          ? ('failed' as const)
                          : null;
                    const isRunning = w.status === 'running';
                    const cliMissing = w.failureReason === 'cli_not_found';
                    const cliLabel =
                      snapshot.detectedClis.find((c) => c.provider === w.provider)?.label || w.provider;
                    const showSubtitle =
                      cliMissing || (group.tone === 'active' && Boolean(w.latestActivity));

                    return (
                      <div
                        key={w.workerId}
                        className={`ws-agent-row ${group.key === 'waiting' ? 'active-tone' : ''}`}
                        onDoubleClick={() => onOpenSession(w)}
                      >
                        <div style={{ marginTop: 1 }}>
                          <AgentBrandIcon
                            provider={w.provider}
                            running={isRunning}
                            statusDot={dot}
                            size={19}
                          />
                        </div>

                        <div className="ws-agent-body">
                          <div className="ws-agent-line1">
                            <span
                              className={`ws-role-chip ws-role-${canonicalWorkerRole(w.role)}`}
                              title={t(workerRoleLabelKey(w.role))}
                            >
                              {t(workerRoleLabelKey(w.role))}
                            </span>
                            <span className="ws-agent-title">{stripDuplicatedRolePrefix(w.title)}</span>
                            {prs.length > 0 && (
                              <span className="ws-agent-pr">
                                <IconPr state="MERGED" />
                                {prs[0]}
                                {prs.length > 1 ? ` +${prs.length - 1}` : ''}
                              </span>
                            )}
                          </div>
                          {showSubtitle && (
                            <div className={`ws-agent-sub${cliMissing ? ' ws-agent-sub-warn' : ''}`}>
                              {cliMissing
                                ? t('agents.cliMissing', { cli: cliLabel })
                                : w.latestActivity}
                            </div>
                          )}
                        </div>

                        <span className="ws-row-date" style={{ marginTop: 2 }}>
                          {relativeTime(w.updatedAt || w.createdAt)}
                        </span>

                        <div style={{ position: 'relative', marginTop: -2 }}>
                          <button
                            className="ws-icon-btn"
                            style={{ width: 22, height: 22, fontSize: 13 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setMenuId((cur) => (cur === w.workerId ? null : w.workerId));
                            }}
                          >
                            ···
                          </button>
                          {menuId === w.workerId && (
                            <div
                              className="ws-popover"
                              style={{ width: 168, top: 24 }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                className="ws-popover-item"
                                style={{ padding: '6px 8px' }}
                                onClick={() => {
                                  setMenuId(null);
                                  onOpenSession(w);
                                }}
                              >
                                <span className="ws-popover-title">{t('agents.menu.openSession')}</span>
                              </button>
                              {w.status === 'running' && (
                                <button
                                  className="ws-popover-item"
                                  style={{ padding: '6px 8px', color: 'var(--danger)' }}
                                  onClick={() => {
                                    setMenuId(null);
                                    onInterrupt(w.workerId);
                                  }}
                                >
                                  <span className="ws-popover-title">{t('agents.menu.stop')}</span>
                                </button>
                              )}
                              {(w.status === 'completed' || w.status === 'failed') &&
                                !w.orchestratorNotified && (
                                  <button
                                    className="ws-popover-item"
                                    style={{ padding: '6px 8px' }}
                                    onClick={() => {
                                      setMenuId(null);
                                      onNotifyOrchestrator(w);
                                    }}
                                  >
                                    <span className="ws-popover-title">{t('agents.menu.report')}</span>
                                  </button>
                                )}
                              {w.failureReason === 'cli_not_found' && onOpenSettings && (
                                <button
                                  className="ws-popover-item"
                                  style={{ padding: '6px 8px' }}
                                  onClick={() => {
                                    setMenuId(null);
                                    onOpenSettings();
                                  }}
                                >
                                  <span className="ws-popover-title">{t('agents.menu.openSettings')}</span>
                                </button>
                              )}
                              <button
                                className="ws-popover-item"
                                style={{ padding: '6px 8px' }}
                                onClick={() => {
                                  setMenuId(null);
                                  onArchiveWorker(w.workerId, !isEffectivelyArchived(w));
                                }}
                              >
                                <span className="ws-popover-title">
                                  {isEffectivelyArchived(w) ? t('agents.menu.unarchive') : t('agents.menu.archive')}
                                </span>
                              </button>
                            </div>
                          )}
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
