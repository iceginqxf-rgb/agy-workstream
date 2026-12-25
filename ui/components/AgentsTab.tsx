import React, { useMemo, useState } from 'react';
import type { WorkerRunMeta, WorkstreamSnapshot } from '../types';
import { IconChevronDown, IconPr, IconSearch } from './Icons';

interface AgentsTabProps {
  snapshot: WorkstreamSnapshot;
  onOpenSession: (worker: WorkerRunMeta) => void;
  onInterrupt: (workerId: string) => void;
  onNotifyOrchestrator: (worker: WorkerRunMeta) => void;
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
}: AgentsTabProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'waiting' | 'running' | 'idle'>('all');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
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
    w.status === 'waiting' ||
    waitingTaskSet.has(w.taskId) ||
    ((w.status === 'completed' || w.status === 'failed') && !w.orchestratorNotified);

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
    const running = list.filter((w) => !isWaiting(w) && (w.status === 'running' || w.status === 'pending'));
    const idle = list.filter(
      (w) => !isWaiting(w) && w.status !== 'running' && w.status !== 'pending'
    );

    return [
      { key: 'waiting', label: 'Waiting on you', items: waiting, highlight: true },
      { key: 'running', label: 'Running', items: running, highlight: false },
      { key: 'idle', label: 'Idle', items: idle, highlight: false },
    ].filter((g) => (filter === 'all' ? g.items.length > 0 : g.key === filter));
  }, [snapshot.workers, query, filter, waitingTaskSet]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className="ws-toolbar">
        <div className="ws-search-box">
          <IconSearch />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search agents..."
          />
        </div>
        <select
          className="ws-select"
          style={{ width: 'auto', height: 28, padding: '0 7px', fontSize: 11.5 }}
          value={filter}
          onChange={(e) => setFilter(e.target.value as typeof filter)}
        >
          <option value="all">All</option>
          <option value="waiting">Waiting</option>
          <option value="running">Running</option>
          <option value="idle">Idle</option>
        </select>
      </div>

      {snapshot.workers.length === 0 ? (
        <div className="ws-empty">
          <p style={{ margin: '0 0 6px', fontWeight: 500 }}>No agents yet</p>
          <p style={{ margin: 0 }}>
            Double-click any spawned worker to open its full session thread right in this sidebar.
          </p>
        </div>
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 20 }}>
          {groups.map((group) => {
            const isCollapsed = Boolean(collapsed[group.key]);
            return (
              <div key={group.key} style={{ marginBottom: 4 }}>
                <button
                  className="ws-group-header"
                  onClick={() => setCollapsed((p) => ({ ...p, [group.key]: !p[group.key] }))}
                >
                  <span style={{ opacity: 0.7 }}>
                    <IconChevronDown />
                  </span>
                  <span>{group.label}</span>
                  <span className="ws-group-count">{group.items.length}</span>
                </button>

                {!isCollapsed &&
                  group.items.map((w) => {
                    const prs = taskPrMap.get(w.taskId) || [];
                    const dotClass = group.highlight ? 'waiting' : w.status;
                    return (
                      <div
                        key={w.workerId}
                        className={`ws-agent-row ${group.highlight ? 'waiting' : ''}`}
                        onDoubleClick={() => onOpenSession(w)}
                        onClick={() => setMenuId(null)}
                        title={`${w.title} · ${w.provider} (${w.model}) — Double-click to open session`}
                      >
                        <span className={`ws-dot ${dotClass}`} />
                        <div className="ws-agent-main">
                          <span className="ws-agent-title">{w.title}</span>
                          {prs.length > 0 && (
                            <span className="ws-agent-pr">
                              <IconPr state="MERGED" />
                              {prs[0]}
                              {prs.length > 1 ? ` +${prs.length - 1}` : ''}
                            </span>
                          )}
                        </div>
                        <span className="ws-row-date">{relativeTime(w.updatedAt || w.createdAt)}</span>
                        <div style={{ position: 'relative' }}>
                          <button
                            className="ws-icon-btn"
                            style={{ width: 22, height: 22, fontSize: 13 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setMenuId((cur) => (cur === w.workerId ? null : w.workerId));
                            }}
                            title="Actions"
                          >
                            ···
                          </button>
                          {menuId === w.workerId && (
                            <div className="ws-popover" style={{ width: 176, top: 24 }}>
                              <button
                                className="ws-popover-item"
                                style={{ padding: '6px 8px' }}
                                onClick={(e) => {
                                  e.stopPropagation();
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
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setMenuId(null);
                                    onInterrupt(w.workerId);
                                  }}
                                >
                                  <span className="ws-popover-title">Stop worker</span>
                                </button>
                              )}
                              {(w.status === 'completed' || w.status === 'failed') &&
                                !w.orchestratorNotified && (
                                  <button
                                    className="ws-popover-item"
                                    style={{ padding: '6px 8px' }}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setMenuId(null);
                                      onNotifyOrchestrator(w);
                                    }}
                                  >
                                    <span className="ws-popover-title">Send to Orchestrator</span>
                                  </button>
                                )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            );
          })}
          <div style={{ padding: '8px 14px', fontSize: 11, color: 'var(--text-tertiary)' }}>
            Tip: double-click any agent row to open its structured session view.
          </div>
        </div>
      )}
    </div>
  );
}
