import React, { useEffect, useMemo, useState } from 'react';
import type { WorkerRunMeta, WorkstreamSnapshot } from '../types';
import { AgentBrandIcon, IconChevronDown, IconPr, IconSearch } from './Icons';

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

type IdleWindow = 'all' | '1h' | '4h' | '8h' | '1d' | '2d' | '7d';

const HOUR_MS = 3_600_000;

const IDLE_WINDOW_CUTOFFS: Record<Exclude<IdleWindow, 'all'>, number> = {
  '1h': HOUR_MS,
  '4h': 4 * HOUR_MS,
  '8h': 8 * HOUR_MS,
  '1d': 24 * HOUR_MS,
  '2d': 48 * HOUR_MS,
  '7d': 7 * 24 * HOUR_MS,
};

const IDLE_WINDOW_LABELS: Record<IdleWindow, string> = {
  all: 'All',
  '1h': '1 hour',
  '4h': '4 hours',
  '8h': '8 hours',
  '1d': '1 day',
  '2d': '2 days',
  '7d': '7 days',
};

export function AgentsTab({
  snapshot,
  onOpenSession,
  onInterrupt,
  onNotifyOrchestrator,
  onArchiveWorker,
  onOpenSettings,
}: AgentsTabProps) {
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ archived: true });
  const [menuId, setMenuId] = useState<string | null>(null);
  const [idleWindow, setIdleWindow] = useState<IdleWindow>('all');
  const [idleMenuOpen, setIdleMenuOpen] = useState(false);

  useEffect(() => {
    if (!idleMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIdleMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [idleMenuOpen]);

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

  // Waiting condition used for legacy "folding": does not require an explicit
  // !archived flag so legacy workers (archived === undefined) can be folded
  // into the Archived group when their task is terminal.
  const isWaitingRaw = (w: WorkerRunMeta) =>
    w.status === 'waiting' ||
    waitingTaskSet.has(w.taskId) ||
    ((w.status === 'completed' || w.status === 'failed') && !w.orchestratorNotified);

  // Legacy workers (archived === undefined) are treated as archived when they
  // are terminal-ish (not running/pending), not waiting, and their task is
  // done or canceled. Explicit true/false always win.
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

  const groups = useMemo(() => {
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

    const waiting = list.filter((w) => !isEffectivelyArchived(w) && isWaitingRaw(w));
    const running = list.filter(
      (w) =>
        !isEffectivelyArchived(w) &&
        !isWaitingRaw(w) &&
        (w.status === 'running' || w.status === 'pending')
    );
    const idleAll = list.filter(
      (w) =>
        !isEffectivelyArchived(w) &&
        !isWaitingRaw(w) &&
        w.status !== 'running' &&
        w.status !== 'pending'
    );
    const cutoff =
      idleWindow === 'all' ? null : IDLE_WINDOW_CUTOFFS[idleWindow];
    const idle =
      cutoff === null
        ? idleAll
        : idleAll.filter((w) => {
            const ts = new Date(w.updatedAt || w.createdAt).getTime();
            return Number.isFinite(ts) && Date.now() - ts <= cutoff;
          });
    const archived = list.filter((w) => isEffectivelyArchived(w));

    const groups = [
      { key: 'waiting', label: 'Waiting on you', items: waiting, tone: 'active' as const },
      { key: 'running', label: 'Running', items: running, tone: 'active' as const },
      { key: 'idle', label: 'Idle', items: idle, tone: 'quiet' as const },
      { key: 'archived', label: 'Archived', items: archived, tone: 'quiet' as const },
    ].filter(
      (g) => g.items.length > 0 || (g.key === 'idle' && idleAll.length > 0)
    );
    return groups;
  }, [snapshot.workers, snapshot.tasks, query, waitingTaskSet, taskStatusMap, idleWindow]);

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}
      onClick={() => {
        setMenuId(null);
        setIdleMenuOpen(false);
      }}
    >
      <div className="ws-toolbar">
        <div className="ws-search-box">
          <IconSearch />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search agents..."
          />
        </div>
      </div>

      {groups.length === 0 ? (
        <div className="ws-empty">No agents</div>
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
                  {group.key === 'idle' && (
                    <div className="ws-idle-filter">
                      <button
                        type="button"
                        className="ws-idle-filter-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setIdleMenuOpen((o) => !o);
                        }}
                        aria-haspopup="menu"
                        aria-expanded={idleMenuOpen}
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
                        {IDLE_WINDOW_LABELS[idleWindow]}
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
                      {idleMenuOpen && (
                        <div
                          className="ws-popover ws-idle-filter-menu"
                          role="menu"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {(Object.keys(IDLE_WINDOW_LABELS) as IdleWindow[]).map((opt) => (
                            <button
                              key={opt}
                              className="ws-popover-item ws-idle-filter-item"
                              role="menuitem"
                              onClick={() => {
                                setIdleWindow(opt);
                                setIdleMenuOpen(false);
                              }}
                            >
                              <span className="ws-popover-title">
                                {IDLE_WINDOW_LABELS[opt]}
                              </span>
                              {opt === idleWindow && (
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
                  )}
                </div>

                {!isCollapsed && group.items.length === 0 && group.key === 'idle' && (
                  <div className="ws-idle-empty">No idle agents in this time range</div>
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
                            <span className="ws-agent-title">{w.title}</span>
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
                                ? `${cliLabel} not found — install or switch CLI in Settings`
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
                                <span className="ws-popover-title">Open session</span>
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
                                  <span className="ws-popover-title">Stop</span>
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
                                    <span className="ws-popover-title">Report to Orchestrator</span>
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
                                  <span className="ws-popover-title">Open Settings</span>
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
                                  {isEffectivelyArchived(w) ? 'Unarchive' : 'Archive'}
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
