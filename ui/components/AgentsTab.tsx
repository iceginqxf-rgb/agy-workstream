import React, { useMemo, useState } from 'react';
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

  const isWaiting = (w: WorkerRunMeta) =>
    !w.archived &&
    (w.status === 'waiting' ||
      waitingTaskSet.has(w.taskId) ||
      ((w.status === 'completed' || w.status === 'failed') && !w.orchestratorNotified));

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

    const waiting = list.filter((w) => isWaiting(w));
    const running = list.filter(
      (w) => !w.archived && !isWaiting(w) && (w.status === 'running' || w.status === 'pending')
    );
    const idle = list.filter(
      (w) => !w.archived && !isWaiting(w) && w.status !== 'running' && w.status !== 'pending'
    );
    const archived = list.filter((w) => Boolean(w.archived));

    return [
      { key: 'waiting', label: 'Waiting on you', items: waiting, tone: 'active' as const },
      { key: 'running', label: 'Running', items: running, tone: 'active' as const },
      { key: 'idle', label: 'Idle', items: idle, tone: 'quiet' as const },
      { key: 'archived', label: 'Archived', items: archived, tone: 'quiet' as const },
    ].filter((g) => g.items.length > 0);
  }, [snapshot.workers, query, waitingTaskSet]);

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}
      onClick={() => setMenuId(null)}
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
                <button
                  className="ws-hairline-head"
                  onClick={() => setCollapsed((p) => ({ ...p, [group.key]: !p[group.key] }))}
                >
                  <span>{group.label}</span>
                  <IconChevronDown collapsed={isCollapsed} />
                  <span className="ws-hairline-rule" />
                  <span className="ws-hairline-count">{group.items.length}</span>
                </button>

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
                                  onArchiveWorker(w.workerId, !w.archived);
                                }}
                              >
                                <span className="ws-popover-title">
                                  {w.archived ? 'Unarchive' : 'Archive'}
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
