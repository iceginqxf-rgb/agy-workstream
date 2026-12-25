import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ReasoningEffort,
  WorkerProfileSelection,
  WorkerProvider,
  WorkstreamSnapshot,
} from '../types';
import { SelectMenu } from './Controls';
import { AgentBrandIcon, IconRefresh } from './Icons';

interface GitHubProjectOption {
  number: number;
  title: string;
  url: string;
  closed: boolean;
}

interface SettingsTabProps {
  snapshot: WorkstreamSnapshot;
  onSaveProfile: (patch: {
    defaultProfile?: WorkerProfileSelection;
    autoNotifyOrchestrator?: boolean;
  }) => void;
  onTriggerRailSync: () => void;
  onRefreshClis: () => void;
  onInstallCli: (provider: WorkerProvider) => void;
  onListGitHubProjects: () => Promise<{ owner: string | null; repo: string | null; projects: GitHubProjectOption[] }>;
  onBindGitHubProject: (projectNumber: number) => Promise<void>;
  onSwitchProject?: (workspaceRoot: string) => void;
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
  onInstallCli,
  onListGitHubProjects,
  onBindGitHubProject,
  onSwitchProject,
  saving,
}: SettingsTabProps) {
  const [provider, setProvider] = useState<WorkerProvider>(snapshot.profiles.defaultProfile.provider);
  const [model, setModel] = useState<string>(snapshot.profiles.defaultProfile.model);
  const [effort, setEffort] = useState<ReasoningEffort>(
    snapshot.profiles.defaultProfile.reasoningEffort
  );
  const [scanning, setScanning] = useState(false);
  const cliScanRef = useRef(false);

  // Keep the worker form in sync when the server auto-selects a different
  // available profile (e.g. saved CLI missing -> pickBestAvailableProfile).
  useEffect(() => {
    const dp = snapshot.profiles.defaultProfile;
    setProvider(dp.provider);
    setModel(dp.model);
    setEffort(dp.reasoningEffort);
  }, [
    snapshot.profiles.defaultProfile.provider,
    snapshot.profiles.defaultProfile.model,
    snapshot.profiles.defaultProfile.reasoningEffort,
  ]);

  // Silently refresh CLI detection once when the Settings tab mounts so
  // versions / install states are fresh without a manual click.
  useEffect(() => {
    if (cliScanRef.current) return;
    cliScanRef.current = true;
    onRefreshClis();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [projects, setProjects] = useState<GitHubProjectOption[]>([]);
  const [projectsOwner, setProjectsOwner] = useState<string | null>(null);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [binding, setBinding] = useState(false);
  const [selectedProject, setSelectedProject] = useState<string>('');

  const loadProjects = useCallback(async () => {
    setProjectsLoading(true);
    try {
      const res = await onListGitHubProjects();
      setProjects(res.projects);
      setProjectsOwner(res.owner);
      const current = snapshot.state.rail.projectNumber;
      if (current && res.projects.some((p) => p.number === current)) {
        setSelectedProject(String(current));
      } else if (res.projects.length > 0) {
        setSelectedProject(String(res.projects[0].number));
      }
    } catch {
      setProjects([]);
    } finally {
      setProjectsLoading(false);
    }
  }, [onListGitHubProjects, snapshot.state.rail.projectNumber]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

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

  const workspaceRoot = snapshot.state.workspaceRoot || '';
  const initialized = snapshot.state.initialized !== false && Boolean(workspaceRoot);
  const projectStatus = !workspaceRoot ? 'none' : initialized ? 'active' : 'uninitialized';
  const statusBadge =
    projectStatus === 'active' ? 'ok' : projectStatus === 'uninitialized' ? 'warn' : '';
  const statusLabel =
    projectStatus === 'active' ? 'active' : projectStatus === 'uninitialized' ? 'uninitialized' : 'none';
  const knownProjects = snapshot.knownProjects || [];

  return (
    <div>
      <div className="ws-section">
        <div className="ws-section-title">
          <span>Project</span>
        </div>
        <div className="ws-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontWeight: 600, fontSize: 12.5 }}>
              {snapshot.state.title || 'Workstream'}
            </div>
            <span className={`ws-badge ${statusBadge}`}>{statusLabel}</span>
          </div>
          <div className="ws-mono" style={{ color: 'var(--text-tertiary)', marginTop: 4, fontSize: 11 }}>
            {workspaceRoot || 'No workspace selected'}
          </div>
          {knownProjects.length > 0 && onSwitchProject && (
            <div className="ws-field" style={{ marginTop: 10 }}>
              <label className="ws-label">Switch project</label>
              <SelectMenu
                searchable
                value={workspaceRoot}
                options={knownProjects.map((p) => ({
                  value: p.workspaceRoot,
                  label: p.title,
                  sublabel: p.workspaceRoot,
                  badge: `${p.taskCount} task${p.taskCount === 1 ? '' : 's'}`,
                }))}
                menuWidth={300}
                onChange={(val) => {
                  if (val && val !== workspaceRoot) onSwitchProject(val);
                }}
              />
            </div>
          )}
        </div>
      </div>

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

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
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
          <button
            className="ws-icon-btn"
            style={{ width: 22, height: 22 }}
            onClick={handleScan}
            title="Re-scan CLIs"
          >
            <IconRefresh spin={scanning} />
          </button>
        </div>
        <div className="ws-card" style={{ padding: '4px 10px' }}>
          {snapshot.detectedClis.map((cli, idx) => {
            const installing = cli.installState === 'installing';
            const errored = cli.installState === 'error';
            const hasInstallCommand = Boolean(cli.installCommand);
            return (
              <div
                key={cli.provider}
                className="ws-cli-row"
                style={{
                  borderBottom:
                    idx === snapshot.detectedClis.length - 1
                      ? 'none'
                      : '1px solid var(--border-subtle)',
                }}
              >
                <div className="ws-cli-main">
                  <span className="ws-cli-line">
                    <AgentBrandIcon provider={cli.provider} size={15} />
                    <span style={{ fontWeight: 500 }}>{cli.label}</span>
                    {cli.version && (
                      <span className="ws-cli-version" title={cli.path || undefined}>
                        v{cli.version}
                      </span>
                    )}
                    {!cli.available && cli.path && (
                      <span className="ws-cli-version" title={cli.path}>
                        {cli.path}
                      </span>
                    )}
                  </span>
                  {cli.installMessage && (
                    <span
                      className={`ws-cli-msg${errored ? ' error' : ''}`}
                      title={cli.installMessage}
                    >
                      {cli.installMessage}
                      {errored && cli.installCommand && (
                        <button
                          type="button"
                          className="ws-cli-copy"
                          onClick={() => {
                            void navigator.clipboard?.writeText(cli.installCommand || '').catch(() => {});
                          }}
                          title="Copy install command"
                        >
                          Copy cmd
                        </button>
                      )}
                    </span>
                  )}
                </div>
                <div className="ws-cli-actions">
                  {cli.available ? (
                    <span className="ws-badge ok">
                      {cli.provider === 'antigravity' ? 'built-in' : 'ready'}
                    </span>
                  ) : installing ? (
                    <button type="button" className="ws-cli-install-btn" disabled>
                      <IconRefresh spin />
                      <span>Installing...</span>
                    </button>
                  ) : hasInstallCommand ? (
                    <button
                      type="button"
                      className="ws-cli-install-btn"
                      onClick={() => onInstallCli(cli.provider)}
                      title={cli.docsUrl || cli.installCommand || undefined}
                    >
                      {errored ? 'Retry' : 'Install'}
                    </button>
                  ) : (
                    <span className="ws-badge">missing</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>GitHub Project</span>
          <button
            className="ws-icon-btn"
            style={{ width: 22, height: 22 }}
            onClick={() => void loadProjects()}
            title="Refresh projects"
            disabled={projectsLoading}
          >
            <IconRefresh spin={projectsLoading} />
          </button>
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
          ) : projects.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {projectsLoading ? 'Loading projects...' : 'No GitHub Projects v2 found for this repository.'}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="ws-field">
                <label className="ws-label">Project</label>
                <SelectMenu
                  searchable
                  value={selectedProject}
                  options={projects.map((p) => ({
                    value: String(p.number),
                    label: p.title,
                    sublabel: `#${p.number}`,
                    badge: p.closed ? 'closed' : undefined,
                  }))}
                  menuWidth={280}
                  onChange={(val) => setSelectedProject(val)}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  className="ws-btn primary"
                  disabled={binding || !selectedProject}
                  onClick={async () => {
                    setBinding(true);
                    try {
                      await onBindGitHubProject(Number(selectedProject));
                    } finally {
                      setBinding(false);
                    }
                  }}
                >
                  {binding ? 'Binding...' : 'Bind Project'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
