import React from 'react';
import type { WorkstreamSnapshot } from '../types';

interface ThreadsLedgerTabProps {
  snapshot: WorkstreamSnapshot;
  onOpenFile: (absPath: string) => void;
  onJumpToTasks: () => void;
}

export function ThreadsLedgerTab({
  snapshot,
  onOpenFile,
  onJumpToTasks,
}: ThreadsLedgerTabProps) {
  const { ledger, threads, sharedFiles } = snapshot;

  const renderTextWithTaskChips = (text: string) => {
    const parts = text.split(/(`TASK-[1-9][0-9]*`)/g);
    return parts.map((part, i) => {
      const m = /^`(TASK-[1-9][0-9]*)`$/.exec(part);
      if (m) {
        return (
          <button key={i} className="ws-chip" onClick={onJumpToTasks}>
            {m[1]}
          </button>
        );
      }
      return <span key={i}>{part}</span>;
    });
  };

  return (
    <div>
      <div className="ws-section">
        <div className="ws-section-title">
          <span>Ledger Progress</span>
          <span>{ledger.progressEstimate}%</span>
        </div>
        <div className="ws-card">
          <div className="ws-progress-track">
            <div className="ws-progress-fill" style={{ width: `${ledger.progressEstimate}%` }} />
          </div>
          <div style={{ fontSize: 12 }}>{ledger.current}</div>
          {ledger.history.length > 0 && (
            <div style={{ marginTop: 8, borderTop: '1px solid var(--border-primary)', paddingTop: 6 }}>
              {ledger.history
                .slice(-5)
                .reverse()
                .map((h, idx) => (
                  <div key={idx} style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 3 }}>
                    <span className="ws-mono" style={{ marginRight: 6 }}>
                      {h.ts.slice(11, 16)}
                    </span>
                    {h.text}
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>Updates & Threads</span>
          <span>{threads.length}</span>
        </div>
        {threads.length === 0 ? (
          <div className="ws-card" style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>
            No updates posted yet.
          </div>
        ) : (
          threads
            .slice()
            .reverse()
            .map((post) => (
              <div key={post.id} className="ws-card">
                <div className="ws-card-meta" style={{ marginTop: 0, marginBottom: 4 }}>
                  <span className="ws-badge">{post.author}</span>
                  <span className="ws-mono">{post.createdAt.slice(11, 16)}</span>
                </div>
                <div style={{ whiteSpace: 'pre-wrap' }}>{renderTextWithTaskChips(post.text)}</div>
              </div>
            ))
        )}
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>Shared Folder</span>
          <span>{sharedFiles.length}</span>
        </div>
        {sharedFiles.length === 0 ? (
          <div className="ws-card" style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>
            Empty. Deliverables and cross-agent notes appear here automatically.
          </div>
        ) : (
          sharedFiles.map((f) => (
            <div key={f.relativePath} className="ws-card" style={{ padding: '6px 9px' }}>
              <div className="ws-card-row" style={{ alignItems: 'center' }}>
                <span className="ws-mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {f.relativePath}
                </span>
                <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(f.absolutePath)}>
                  Open
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
