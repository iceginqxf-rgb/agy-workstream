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
  onTriggerGitHubSync: (opts?: { silent?: boolean; ifStaleMs?: number }) => void;
  onRefreshClis: (opts?: { silent?: boolean }) => void;
  onInstallCli: (provider: WorkerProvider) => void;
  onListGitHubProjects: () => Promise<{ owner: string | null; repo: string | null; projects: GitHubProjectOption[] }>;
  onBindGitHubProject: (projectNumber: number) => Promise<void>;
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
  onTriggerGitHubSync,
  onRefreshClis,
  onInstallCli,
  onListGitHubProjects,
  onBindGitHubProject,
  saving,
}: SettingsTabProps) {
  const [provider, setProvider] = useState<WorkerProvider>(snapshot.profiles.defaultProfile.provider);
  const [model, setModel] = useState<string>(snapshot.profiles.defaultProfile.model);
  const [effort, setEffort] = useState<ReasoningEffort>(
    snapshot.profiles.defaultProfile.reasoningEffort
  );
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
  // versions / install states are fresh without a manual click. Also kick a
  // throttled background GitHub sync when a project is already bound.
  const ghEnabledRef = useRef(snapshot.state.githubProject.enabled);
  useEffect(() => {
    if (cliScanRef.current) return;
    cliScanRef.current = true;
    onRefreshClis({ silent: true });
    if (ghEnabledRef.current) {
      onTriggerGitHubSync({ silent: true, ifStaleMs: 60_000 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [projects, setProjects] = useState<GitHubProjectOption[]>([]);
  const [projectsOwner, setProjectsOwner] = useState<string | null>(null);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [binding, setBinding] = useState(false);
  const [selectedProject, setSelectedProject] = useState<string>('');
  const [syncRetrying, setSyncRetrying] = useState(false);

  const loadProjects = useCallback(async () => {
    setProjectsLoading(true);
    try {
      const res = await onListGitHubProjects();
      setProjects(res.projects);
      setProjectsOwner(res.owner);
      const current = snapshot.state.githubProject.projectNumber;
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
  }, [onListGitHubProjects, snapshot.state.githubProject.projectNumber]);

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

  // Fallback target when the selected CLI is missing: the best ready CLI in
  // priority order (droid > codex > claude > pi > antigravity), mirroring the
  // server-side pickBestAvailableProfile ordering.
  const CLI_PRIORITY: WorkerProvider[] = ['droid', 'codex', 'claude', 'pi', 'antigravity'];
  const missingCli = selectedCli && !selectedCli.available ? selectedCli : null;
  const fallbackCli = missingCli
    ? CLI_PRIORITY.map((p) => snapshot.detectedClis.find((c) => c.provider === p && c.available))
        .find((c): c is NonNullable<typeof c> => Boolean(c)) ?? null
    : null;

  const workspaceRoot = snapshot.state.workspaceRoot || '';
  const initialized = snapshot.state.initialized !== false && Boolean(workspaceRoot);
  const projectStatus = !workspaceRoot ? 'none' : initialized ? 'active' : 'uninitialized';
  const statusBadge =
    projectStatus === 'active' ? 'ok' : projectStatus === 'uninitialized' ? 'warn' : '';
  const statusLabel =
    projectStatus === 'active' ? 'active' : projectStatus === 'uninitialized' ? 'uninitialized' : 'none';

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
            {workspaceRoot || 'Waiting for project context'}
          </div>
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>Default Worker</span>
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

          {missingCli && (
            <div className="ws-inline-callout">
              <span className="ws-inline-callout-text">
                {missingCli.label} is not installed on this machine.
              </span>
              <span className="ws-inline-callout-actions">
                {missingCli.installCommand && (
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm"
                    onClick={() => onInstallCli(missingCli.provider)}
                  >
                    Install {missingCli.label}
                  </button>
                )}
                {fallbackCli && (
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm"
                    onClick={() => handleProviderChange(fallbackCli.provider)}
                  >
                    Switch to {fallbackCli.label}
                  </button>
                )}
              </span>
            </div>
          )}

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
        </div>
        <div className="ws-card">
          {snapshot.state.githubProject.enabled ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                  {snapshot.state.githubProject.projectTitle || `Project #${snapshot.state.githubProject.projectNumber}`}
                </div>
                <span className="ws-badge ok">Connected</span>
              </div>
              <div className="ws-mono" style={{ color: 'var(--text-tertiary)', marginTop: 4 }}>
                {snapshot.state.githubProject.owner}/{snapshot.state.githubProject.repo} #{snapshot.state.githubProject.projectNumber}
              </div>
              {snapshot.state.githubProject.lastError && (
                <div
                  className="ws-inline-callout ws-inline-callout-warn"
                  title={snapshot.state.githubProject.lastErrorDetail || snapshot.state.githubProject.lastError}
                >
                  <span className="ws-inline-callout-text">
                    {snapshot.state.githubProject.lastError}
                  </span>
                  <span className="ws-inline-callout-actions">
                    <button
                      type="button"
                      className="ws-btn ws-btn-sm"
                      disabled={syncRetrying}
                      onClick={async () => {
                        setSyncRetrying(true);
                        try {
                          await onTriggerGitHubSync();
                        } finally {
                          setSyncRetrying(false);
                        }
                      }}
                    >
                      {syncRetrying ? 'Retrying...' : 'Retry'}
                    </button>
                  </span>
                </div>
              )}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginTop: 10,
                  fontSize: 11,
                  color: 'var(--text-tertiary)',
                }}
              >
                {snapshot.state.githubProject.syncing ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <IconRefresh spin />
                    Syncing...
                  </span>
                ) : snapshot.state.githubProject.lastSyncedAt ? (
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                    Auto-sync · Synced {formatLocalTime(snapshot.state.githubProject.lastSyncedAt)}
                  </span>
                ) : (
                  <span>Auto-sync enabled</span>
                )}
              </div>
            </>
          ) : projects.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {projectsLoading ? (
                'Loading projects...'
              ) : (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span>No GitHub Projects v2 found for this repository.</span>
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm"
                    onClick={() => void loadProjects()}
                  >
                    Check again
                  </button>
                </span>
              )}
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
