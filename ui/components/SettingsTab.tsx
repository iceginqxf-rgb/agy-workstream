import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ReasoningEffort,
  UiLanguagePreference,
  WorkerProfileSelection,
  WorkerProvider,
  WorkstreamSnapshot,
} from '../types';
import {
  LOCALE_NATIVE_LABELS,
  SUPPORTED_LOCALES,
  resolveLocale,
  useI18n,
  formatTimeShort,
  type MessageKey,
} from '../i18n';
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
  hostLocale: string;
  uiLanguage: UiLanguagePreference;
  onChangeLanguage: (next: UiLanguagePreference) => void;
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

export function SettingsTab({
  snapshot,
  hostLocale,
  uiLanguage,
  onChangeLanguage,
  onSaveProfile,
  onTriggerGitHubSync,
  onRefreshClis,
  onInstallCli,
  onListGitHubProjects,
  onBindGitHubProject,
  saving,
}: SettingsTabProps) {
  const { t, rawLocale } = useI18n();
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
        badge: cli.available
          ? cli.provider === 'antigravity'
            ? t('settings.badge.builtin')
            : t('settings.badge.ready')
          : t('settings.badge.missing'),
      })),
    [snapshot.detectedClis, t]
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
  const statusLabelKey: MessageKey =
    projectStatus === 'active' ? 'settings.status.active' : projectStatus === 'uninitialized' ? 'settings.status.uninitialized' : 'settings.status.none';

  return (
    <div>
      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('settings.project')}</span>
        </div>
        <div className="ws-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontWeight: 600, fontSize: 12.5 }}>
              {snapshot.state.title || 'Workstream'}
            </div>
            <span className={`ws-badge ${statusBadge}`}>{t(statusLabelKey)}</span>
          </div>
          <div className="ws-mono" style={{ color: 'var(--text-tertiary)', marginTop: 4, fontSize: 11 }}>
            {workspaceRoot || t('settings.waitingContext')}
          </div>
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('settings.appearance')}</span>
        </div>
        <div className="ws-card">
          <div className="ws-field">
            <label className="ws-label">{t('settings.language')}</label>
            <SelectMenu
              value={uiLanguage}
              options={[
                {
                  value: 'auto',
                  label: t('settings.languageAuto', {
                    locale: LOCALE_NATIVE_LABELS[resolveLocale(hostLocale)],
                  }),
                  sublabel: hostLocale,
                },
                ...SUPPORTED_LOCALES.map((loc) => ({
                  value: loc,
                  label: LOCALE_NATIVE_LABELS[loc],
                  sublabel: loc,
                })),
              ]}
              onChange={(val) => onChangeLanguage(val as UiLanguagePreference)}
            />
          </div>
          <div
            style={{
              fontSize: 11,
              color: 'var(--text-tertiary)',
              marginTop: 6,
              lineHeight: 1.4,
            }}
          >
            {t('settings.languageHint')}
          </div>
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('settings.defaultWorker')}</span>
        </div>
        <div className="ws-card">
          <div className="ws-field">
            <label className="ws-label">{t('settings.cli')}</label>
            <SelectMenu
              value={provider}
              options={cliOptions}
              onChange={(val) => handleProviderChange(val as WorkerProvider)}
            />
          </div>

          {missingCli && (
            <div className="ws-inline-callout">
              <span className="ws-inline-callout-text">
                {t('settings.cliMissing', { cli: missingCli.label })}
              </span>
              <span className="ws-inline-callout-actions">
                {missingCli.installCommand && (
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm"
                    onClick={() => onInstallCli(missingCli.provider)}
                  >
                    {t('settings.installNamed', { cli: missingCli.label })}
                  </button>
                )}
                {fallbackCli && (
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm"
                    onClick={() => handleProviderChange(fallbackCli.provider)}
                  >
                    {t('settings.switchTo', { cli: fallbackCli.label })}
                  </button>
                )}
              </span>
            </div>
          )}

          <div className="ws-grid-2">
            <div className="ws-field">
              <label className="ws-label">{t('settings.model')}</label>
              <SelectMenu
                searchable
                value={model}
                options={modelOptions}
                menuWidth={268}
                onChange={(val) => setModel(val)}
              />
            </div>

            <div className="ws-field">
              <label className="ws-label">{t('settings.effort')}</label>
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
              {saving ? t('settings.saving') : t('settings.save')}
            </button>
          </div>
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('settings.localClis')}</span>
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
                          title={t('settings.copyCmdTitle')}
                        >
                          {t('settings.copyCmd')}
                        </button>
                      )}
                    </span>
                  )}
                </div>
                <div className="ws-cli-actions">
                  {cli.available ? (
                    <span className="ws-badge ok">
                      {cli.provider === 'antigravity' ? t('settings.badge.builtin') : t('settings.badge.ready')}
                    </span>
                  ) : installing ? (
                    <button type="button" className="ws-cli-install-btn" disabled>
                      <IconRefresh spin />
                      <span>{t('settings.installing')}</span>
                    </button>
                  ) : hasInstallCommand ? (
                    <button
                      type="button"
                      className="ws-cli-install-btn"
                      onClick={() => onInstallCli(cli.provider)}
                      title={cli.docsUrl || cli.installCommand || undefined}
                    >
                      {errored ? t('settings.retry') : t('settings.install')}
                    </button>
                  ) : (
                    <span className="ws-badge">{t('settings.badge.missing')}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('settings.githubProject')}</span>
        </div>
        <div className="ws-card">
          {snapshot.state.githubProject.enabled ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                  {snapshot.state.githubProject.projectTitle || `Project #${snapshot.state.githubProject.projectNumber}`}
                </div>
                <span className="ws-badge ok">{t('settings.connected')}</span>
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
                      {syncRetrying ? t('settings.retrying') : t('settings.retry')}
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
                    {t('settings.syncing')}
                  </span>
                ) : snapshot.state.githubProject.lastSyncedAt ? (
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {t('settings.autoSync')} · {t('settings.synced', { time: formatTimeShort(snapshot.state.githubProject.lastSyncedAt, rawLocale) })}
                  </span>
                ) : (
                  <span>{t('settings.autoSyncEnabled')}</span>
                )}
              </div>
            </>
          ) : projects.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {projectsLoading ? (
                t('settings.loadingProjects')
              ) : (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span>{t('settings.noProjects')}</span>
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm"
                    onClick={() => void loadProjects()}
                  >
                    {t('settings.checkAgain')}
                  </button>
                </span>
              )}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="ws-field">
                <label className="ws-label">{t('settings.project')}</label>
                <SelectMenu
                  searchable
                  value={selectedProject}
                  options={projects.map((p) => ({
                    value: String(p.number),
                    label: p.title,
                    sublabel: `#${p.number}`,
                    badge: p.closed ? t('settings.badge.closed') : undefined,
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
                  {binding ? t('settings.binding') : t('settings.bindProject')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
