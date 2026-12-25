import React from 'react';
import type { WorkerRunMeta, WorkstreamSnapshot } from '../types';

interface AgentsTabProps {
  snapshot: WorkstreamSnapshot;
  onInterrupt: (workerId: string) => void;
  onNotifyOrchestrator: (worker: WorkerRunMeta) => void;
}

export function AgentsTab({ snapshot, onInterrupt, onNotifyOrchestrator }: AgentsTabProps) {
  if (snapshot.workers.length === 0) {
    return (
      <div className="ws-empty">
        <p style={{ margin: '0 0 6px', fontWeight: 500 }}>No workers spawned yet</p>
        <p style={{ margin: 0 }}>
          Workers launched by the Orchestrator (codex, droid, pi, claude, or native subagents) appear here with live status and handoffs.
        </p>
      </div>
    );
  }

  return (
    <div>
      {snapshot.workers.map((w) => {
        const handoff = snapshot.handoffs[w.workerId];
        return (
          <div key={w.workerId} className="ws-card">
            <div className="ws-card-row">
              <div style={{ minWidth: 0 }}>
                <div className="ws-card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className={`ws-dot ${w.status}`} />
                  <span>{w.title}</span>
                </div>
                <div className="ws-card-meta">
                  <span className="ws-chip">{w.taskId}</span>
                  <span className="ws-badge info">{w.provider}</span>
                  <span className="ws-mono">{w.model}</span>
                  <span className="ws-badge">{w.reasoningEffort}</span>
                  <span className="ws-badge">{w.status}</span>
                  {w.failureReason && <span className="ws-badge danger">{w.failureReason}</span>}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 5 }}>
                {w.status === 'running' && (
                  <button className="ws-btn ws-btn-sm danger" onClick={() => onInterrupt(w.workerId)}>
                    Stop
                  </button>
                )}
                {(w.status === 'completed' || w.status === 'failed') && !w.orchestratorNotified && (
                  <button
                    className="ws-btn ws-btn-sm primary"
                    onClick={() => onNotifyOrchestrator(w)}
                  >
                    Send to Orchestrator
                  </button>
                )}
              </div>
            </div>

            {w.latestActivity && (
              <div
                style={{
                  marginTop: 6,
                  fontSize: 11.5,
                  color: 'var(--text-secondary)',
                  wordBreak: 'break-word',
                }}
              >
                {w.latestActivity}
              </div>
            )}

            {handoff && (
              <div
                style={{
                  marginTop: 7,
                  paddingTop: 7,
                  borderTop: '1px solid var(--border-primary)',
                  fontSize: 11.5,
                }}
              >
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                  <span
                    className={`ws-badge ${
                      handoff.successState === 'success'
                        ? 'ok'
                        : handoff.successState === 'partial'
                          ? 'warn'
                          : 'danger'
                    }`}
                  >
                    handoff: {handoff.successState}
                  </span>
                  {handoff.returnToOrchestrator && (
                    <span className="ws-badge warn">returnToOrchestrator</span>
                  )}
                  <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                    {handoff.handoff.verification.commandsRun.length} check(s)
                  </span>
                </div>
                <div style={{ color: 'var(--text-primary)' }}>{handoff.handoff.salientSummary}</div>
                {handoff.handoff.discoveredIssues.length > 0 && (
                  <div style={{ marginTop: 4, color: 'var(--text-secondary)' }}>
                    Issues: {handoff.handoff.discoveredIssues.length}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
