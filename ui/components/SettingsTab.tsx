import React, { useState } from 'react';
import type {
  ReasoningEffort,
  WorkerProfileSelection,
  WorkerProvider,
  WorkstreamSnapshot,
} from '../types';

interface SettingsTabProps {
  snapshot: WorkstreamSnapshot;
  onSaveProfile: (patch: {
    defaultProfile?: WorkerProfileSelection;
    autoNotifyOrchestrator?: boolean;
  }) => void;
  onTriggerRailSync: () => void;
  onRefreshClis: () => void;
  saving?: boolean;
}

const EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];

export function SettingsTab({
  snapshot,
  onSaveProfile,
  onTriggerRailSync,
  onRefreshClis,
  saving,
}: SettingsTabProps) {
  const [provider, setProvider] = useState<WorkerProvider>(snapshot.profiles.defaultProfile.provider);
  const [model, setModel] = useState<string>(snapshot.profiles.defaultProfile.model);
  const [effort, setEffort] = useState<ReasoningEffort>(
    snapshot.profiles.defaultProfile.reasoningEffort
  );
  const [autoNotify, setAutoNotify] = useState<boolean>(snapshot.profiles.autoNotifyOrchestrator);

  const selectedCli = snapshot.detectedClis.find((c) => c.provider === provider);

  const handleProviderChange = (next: WorkerProvider) => {
    setProvider(next);
    const info = snapshot.detectedClis.find((c) => c.provider === next);
    if (info && info.suggestedModels.length > 0) {
      setModel(info.suggestedModels[0]);
    }
  };

  return (
    <div>
      <div className="ws-section">
        <div className="ws-section-title">
          <span>Default Worker CLI</span>
          <button className="ws-btn ws-btn-sm" onClick={onRefreshClis}>
            Re-scan CLIs
          </button>
        </div>
        <div className="ws-card">
          <div className="ws-field">
            <label className="ws-label">Coding Agent CLI</label>
            <select
              className="ws-select"
              value={provider}
              onChange={(e) => handleProviderChange(e.target.value as WorkerProvider)}
            >
              {snapshot.detectedClis.map((cli) => (
                <option key={cli.provider} value={cli.provider}>
                  {cli.label} {cli.available ? '(Installed)' : '(Not found)'}
                </option>
              ))}
            </select>
            {selectedCli && (
              <div className="ws-card-meta" style={{ marginTop: 4 }}>
                <span className={`ws-badge ${selectedCli.available ? 'ok' : 'danger'}`}>
                  {selectedCli.available ? 'Ready' : 'Missing'}
                </span>
                {selectedCli.notes && <span>{selectedCli.notes}</span>}
              </div>
            )}
          </div>

          <div className="ws-grid-2">
            <div className="ws-field">
              <label className="ws-label">Model</label>
              <input
                className="ws-input"
                list="ws-model-suggestions"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Model ID"
              />
              <datalist id="ws-model-suggestions">
                {selectedCli?.modelOptions && selectedCli.modelOptions.length > 0
                  ? selectedCli.modelOptions.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))
                  : (selectedCli?.suggestedModels || []).map((m) => (
                      <option key={m} value={m} />
                    ))}
              </datalist>
            </div>

            <div className="ws-field">
              <label className="ws-label">Thinking / Reasoning Effort</label>
              <select
                className="ws-select"
                value={effort}
                onChange={(e) => setEffort(e.target.value as ReasoningEffort)}
              >
                {EFFORTS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="ws-option" style={{ marginTop: 4 }}>
            <input
              type="checkbox"
              checked={autoNotify}
              onChange={(e) => setAutoNotify(e.target.checked)}
            />
            <span>Auto-wake Orchestrator when a worker finishes or fails</span>
          </label>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
              Worktrees & shared storage are managed automatically.
            </span>
            <button
              className="ws-btn primary"
              disabled={saving}
              onClick={() =>
                onSaveProfile({
                  defaultProfile: { provider, model: model.trim() || 'inherit', reasoningEffort: effort },
                  autoNotifyOrchestrator: autoNotify,
                })
              }
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>Installed Local CLIs</span>
        </div>
        <div className="ws-card">
          {snapshot.detectedClis.map((cli) => (
            <div
              key={cli.provider}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '4px 0',
                borderBottom: '1px solid var(--border-primary)',
                fontSize: 12,
              }}
            >
              <span>{cli.label}</span>
              <span className={`ws-badge ${cli.available ? 'ok' : ''}`}>
                {cli.available ? (cli.provider === 'antigravity' ? 'built-in' : 'installed') : 'absent'}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>Rail (GitHub Projects v2)</span>
        </div>
        <div className="ws-card">
          {snapshot.state.rail.enabled ? (
            <>
              <div style={{ fontWeight: 500, marginBottom: 4 }}>
                {snapshot.state.rail.projectTitle || `Project #${snapshot.state.rail.projectNumber}`}
              </div>
              <div className="ws-card-meta">
                <span className="ws-badge ok">Connected</span>
                <span className="ws-mono">
                  {snapshot.state.rail.owner}/{snapshot.state.rail.repo} #{snapshot.state.rail.projectNumber}
                </span>
              </div>
              {snapshot.state.rail.lastError && (
                <div className="ws-notice error" style={{ marginTop: 8 }}>
                  {snapshot.state.rail.lastError}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 9 }}>
                <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  {snapshot.state.rail.lastSyncedAt
                    ? `Last sync: ${snapshot.state.rail.lastSyncedAt.slice(11, 19)}`
                    : 'Not synced yet'}
                </span>
                <button className="ws-btn primary" onClick={onTriggerRailSync}>
                  Sync Now
                </button>
              </div>
            </>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Not bound yet. Ask the Orchestrator to run <code className="ws-mono">rail_bind_project</code> with your GitHub Project v2 number to sync issues, Fishbone sub-tasks, and live agent badges with Rail Desktop.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
