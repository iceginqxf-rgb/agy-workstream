import React from 'react';
import type { WorkstreamSnapshot } from '../types';
import { useI18n } from '../i18n';
import { IconFile } from './Icons';

interface FilesTabProps {
  snapshot: WorkstreamSnapshot;
  onOpenFile: (absPath: string) => void;
}

export function FilesTab({ snapshot, onOpenFile }: FilesTabProps) {
  const { t } = useI18n();
  const planFiles = snapshot.tasks.map((t) => ({
    id: t.id,
    label: `${t.id} / plan.md`,
    absPath: `${snapshot.state.workstreamDir}/tasks/${t.id}/plan.md`,
  }));

  return (
    <div className="ws-pane-pad">
      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('files.taskPlans')}</span>
          <span>{planFiles.length}</span>
        </div>
        {planFiles.length === 0 ? (
          <div className="ws-empty" style={{ padding: '14px 0' }}>{t('files.noPlans')}</div>
        ) : (
          planFiles.map((p) => (
            <div key={p.id} className="ws-file-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <IconFile />
                <span className="ws-mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {p.label}
                </span>
              </div>
              <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(p.absPath)}>
                {t('files.open')}
              </button>
            </div>
          ))
        )}
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('files.sharedFolder')}</span>
          <span>{snapshot.sharedFiles.length}</span>
        </div>
        {snapshot.sharedFiles.length === 0 ? (
          <div className="ws-empty" style={{ padding: '14px 0' }}>{t('files.empty')}</div>
        ) : (
          snapshot.sharedFiles.map((f) => (
            <div key={f.relativePath} className="ws-file-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <IconFile />
                <span className="ws-mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {f.relativePath}
                </span>
              </div>
              <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(f.absolutePath)}>
                {t('files.open')}
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
