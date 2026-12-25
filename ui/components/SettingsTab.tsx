import React, { useMemo, useState } from 'react';
import type {
  ReasoningEffort,
  WorkerProfileSelection,
  WorkerProvider,
  WorkstreamSnapshot,
} from '../types';
import { SelectMenu, ToggleSwitch } from './Controls';
import { AgentBrandIcon, IconRefresh } from './Icons';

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

function formatLocalTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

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
  const [scanning, setScanning] = useState(false);

  const selectedCli = snapshot.detectedClis.find((c) => c.provider === provider);

  const cliOptions = useMemo(
    () =>
      snapshot.detectedClis.map((cli) => ({
        value: cli.provider,
        label: cli.label,
        icon: <AgentBrandIcon provider={cli.provider} size={15} />,
        badge: cli.available ? (cli.provider === 'antigravity' ? 'built-in' : 'ready') : 'missing',
      })),
    [snapshot.detectedClis]
  );

  const modelOptions = useMemo(() => {
    const raw =
      selectedCli?.modelOptions && selectedCli.modelOptions.length > 0
        ? selectedCli.modelOptions
        : (selectedCli?.suggestedModels || []).map((id) => ({ id, label: id }));
    const mapped = raw.map((m) => ({
      value: m.id,
      label: m.label,
      sublabel: m.label !== m.id ? m.id : undefined,
    }));
    if (model && !mapped.some((m) => m.value === model)) {
      return [{ value: model, label: model }, ...mapped];
    }
    return mapped;
  }, [selectedCli, model]);

  const handleProviderChange = (next: WorkerProvider) => {
    setProvider(next);
    const info = snapshot.detectedClis.find((c) => c.provider === next);
    if (info?.modelOptions && info.modelOptions.length > 0) {
      setModel(info.modelOptions[0].id);
    } else if (info && info.suggestedModels.length > 0) {
      setModel(info.suggestedModels[0]);
    }
  };

  const handleScan = () => {
    setScanning(true);
    onRefreshClis();
    setTimeout(() => setScanning(false), 600);
  };

  return (
    <div>
      <div className="ws-section">
        <div className="ws-section-title">
          <span>Default Worker</span>
          <button
            className="ws-icon-btn"
            style={{ width: 22, height: 22 }}
            onClick={handleScan}
            title="Re-scan CLIs"
          >
            <IconRefresh spin={scanning} />
          </button>
        </div>
        <div className="ws-card">
          <div className="ws-field">
            <label className="ws-label">CLI</label>
            <SelectMenu
              value={provider}
              options={cliOptions}
              onChange={(val) => handleProviderChange(val as WorkerProvider)}
            />
          </div>

          <div className="ws-grid-2">
            <div className="ws-field">
              <label className="ws-label">Model</label>
              <SelectMenu
                searchable
                value={model}
                options={modelOptions}
                menuWidth={268}
                onChange={(val) => setModel(val)}
              />
            </div>

            <div className="ws-field">
              <label className="ws-label">Effort</label>
              <SelectMenu
                align="right"
                value={effort}
                options={EFFORTS.map((lvl) => ({ value: lvl, label: lvl }))}
                onChange={(val) => setEffort(val as ReasoningEffort)}
              />
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--border-primary)', margin: '8px 0 6px', paddingTop: 4 }}>
            <ToggleSwitch
              checked={autoNotify}
              onChange={setAutoNotify}
              label="Auto-wake Orchestrator on completion"
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
            <button
              className="ws-btn primary"
              disabled={saving}
              onClick={() =>
                onSaveProfile({
                  defaultProfile: {
                    provider,
                    model: model.trim() || 'inherit',
                    reasoningEffort: effort,
                  },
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
          <span>Local CLIs</span>
        </div>
        <div className="ws-card" style={{ padding: '4px 10px' }}>
          {snapshot.detectedClis.map((cli, idx) => (
            <div
              key={cli.provider}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '7px 0',
                borderBottom:
                  idx === snapshot.detectedClis.length - 1
                    ? 'none'
                    : '1px solid var(--border-primary)',
                fontSize: 12,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <AgentBrandIcon provider={cli.provider} size={15} />
                <span style={{ fontWeight: 500 }}>{cli.label}</span>
              </span>
              <span className={`ws-badge ${cli.available ? 'ok' : ''}`}>
                {cli.available ? (cli.provider === 'antigravity' ? 'built-in' : 'ready') : 'missing'}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>Rail Project</span>
        </div>
        <div className="ws-card">
          {snapshot.state.rail.enabled ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                  {snapshot.state.rail.projectTitle || `Project #${snapshot.state.rail.projectNumber}`}
                </div>
                <span className="ws-badge ok">Connected</span>
              </div>
              <div className="ws-mono" style={{ color: 'var(--text-tertiary)', marginTop: 4 }}>
                {snapshot.state.rail.owner}/{snapshot.state.rail.repo} #{snapshot.state.rail.projectNumber}
              </div>
              {snapshot.state.rail.lastError && (
                <div className="ws-notice" style={{ margin: '8px 0 0', background: 'var(--danger-bg)', color: 'var(--danger)' }}>
                  {snapshot.state.rail.lastError}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
                <span style={{ fontSize: 11, color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                  {snapshot.state.rail.lastSyncedAt
                    ? `Synced ${formatLocalTime(snapshot.state.rail.lastSyncedAt)}`
                    : 'Not synced'}
                </span>
                <button className="ws-btn primary" onClick={onTriggerRailSync}>
                  Sync Now
                </button>
              </div>
            </>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Not connected
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
