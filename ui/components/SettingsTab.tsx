import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DelegationMode,
  DetectedCliInfo,
  ReasoningEffort,
  UiLanguagePreference,
  WorkerProfileSelection,
  WorkerProvider,
  WorkerRole,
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
import { MODES, resolvePendingMode } from '../utils/delegation-mode';
import { SelectMenu } from './Controls';
import { AgentBrandIcon, IconChevronDown, IconRefresh } from './Icons';
import { KnownProjectList } from './KnownProjectList';
import { ModeBreakdown } from './ModeBreakdown';
import { ModeConfirmDialog } from './ModeConfirmDialog';
import { TaskSourceConfirmDialog } from './TaskSourceConfirmDialog';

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
  delegationMode: DelegationMode;
  onChangeDelegationMode: (mode: DelegationMode) => void;
  onSaveProfile: (patch: {
    defaultProfile?: WorkerProfileSelection;
    roleOverrides?: Partial<Record<OverridableRole, WorkerProfileSelection | null>>;
    autoNotifyOrchestrator?: boolean;
  }) => void;
  onTriggerGitHubSync: (opts?: { silent?: boolean; ifStaleMs?: number }) => void;
  onRefreshClis: (opts?: { silent?: boolean }) => void;
  onRefreshCliStatus: () => void;
  onInstallCli: (provider: WorkerProvider) => void;
  onListGitHubProjects: () => Promise<{ owner: string | null; repo: string | null; projects: GitHubProjectOption[] }>;
  onBindGitHubProject: (projectNumber: number) => Promise<void>;
  onUnbindGitHubProject: () => Promise<void>;
  onDisconnectProject?: () => void;
  onSelectKnownProject?: (workspaceRoot: string) => void;
  saving?: boolean;
}

const EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];
const EFFORT_OPTIONS = EFFORTS.map((lvl) => ({ value: lvl, label: lvl }));

/**
 * Reasoning efforts each CLI family understands, in ascending strength. Used
 * to project a rich per-model effort ladder (e.g. `xhigh`/`max`/`ultra`) onto
 * the levels the selected CLI can actually consume.
 */
const PROVIDER_EFFORT_LADDER: Record<WorkerProvider, string[]> = {
  codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
  droid: ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'],
  claude: ['low', 'medium', 'high'],
  antigravity: ['low', 'medium', 'high', 'xhigh'],
};

function clampEffortToLadder(effort: string, ladder: string[]): string {
  if (ladder.includes(effort)) return effort;
  const all = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
  const idx = all.indexOf(effort);
  if (idx < 0) return ladder[ladder.length - 1] || effort;
  // Nearest lower rung the provider supports, otherwise its strongest.
  for (let i = idx; i >= 0; i--) {
    if (ladder.includes(all[i])) return all[i];
  }
  return ladder[ladder.length - 1];
}

export interface EffortChoice {
  value: string;
  label: string;
}

export function resolveEffortChoices(
  cli: DetectedCliInfo | undefined,
  model: string
): { options: EffortChoice[]; defaultEffort: string } {
  const ladder = (cli && PROVIDER_EFFORT_LADDER[cli.provider]) || EFFORTS;
  const opt = cli?.modelOptions?.find((m) => m.id === model);
  const fallback = ladder.includes('high') ? 'high' : ladder[ladder.length - 1] || 'high';
  if (!opt) {
    return {
      options: ladder.map((lvl) => ({ value: lvl, label: lvl })),
      defaultEffort: fallback,
    };
  }
  const raw =
    opt.supportedReasoningEfforts && opt.supportedReasoningEfforts.length > 0
      ? opt.supportedReasoningEfforts
      : ladder;
  const supported = raw.filter((lvl) => ladder.includes(lvl));
  const levels = supported.length > 0 ? supported : ladder;
  const desired = opt.defaultReasoningEffort || fallback;
  const defaultEffort = levels.includes(desired) ? desired : clampEffortToLadder(desired, levels);
  return {
    options: levels.map((lvl) => ({ value: lvl, label: lvl })),
    defaultEffort: levels.includes(defaultEffort) ? defaultEffort : levels[levels.length - 1],
  };
}

type OverridableRole = Exclude<WorkerRole, 'default'>;
type RoleDrafts = Partial<Record<OverridableRole, WorkerProfileSelection>>;

const ROLES: Array<{ role: OverridableRole; labelKey: MessageKey }> = [
  { role: 'research', labelKey: 'settings.roles.research' },
  { role: 'implementation', labelKey: 'settings.roles.implementation' },
  { role: 'review', labelKey: 'settings.roles.review' },
  { role: 'verification', labelKey: 'settings.roles.verification' },
];

function firstModel(cli: DetectedCliInfo | undefined): string | undefined {
  return cli?.modelOptions?.[0]?.id ?? cli?.suggestedModels[0];
}

function buildModelOptions(cli: DetectedCliInfo | undefined, model: string) {
  const raw =
    cli?.modelOptions && cli.modelOptions.length > 0
      ? cli.modelOptions
      : (cli?.suggestedModels || []).map((id) => ({ id, label: id }));
  const mapped = raw.map((m) => ({
    value: m.id,
    label: m.label,
    sublabel: m.label !== m.id ? m.id : undefined,
  }));
  if (model && !mapped.some((m) => m.value === model)) {
    return [{ value: model, label: model }, ...mapped];
  }
  return mapped;
}

function ModeSelector({
  value,
  onChange,
}: {
  value: DelegationMode;
  onChange: (mode: DelegationMode) => void;
}) {
  const { t } = useI18n();
  const [pinned, setPinned] = useState<DelegationMode | null>(null);
  const [preview, setPreview] = useState<DelegationMode | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const openMode = preview ?? pinned;
  const openInfo = MODES.find((m) => m.mode === openMode);
  const [requested, setRequested] = useState<DelegationMode | null>(null);
  const pending = resolvePendingMode(value, requested);

  // Forget a request the snapshot has already satisfied, so a later external
  // mode change cannot bring the dialog back.
  useEffect(() => {
    if (requested === value) setRequested(null);
  }, [requested, value]);

  const close = () => {
    setPinned(null);
    setPreview(null);
  };

  useEffect(() => {
    if (!openMode) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMode]);

  return (
    <div className="ws-mode-wrap" ref={wrapRef}>
      <div className="ws-mode-seg" role="group" aria-label={t('settings.mode.title')}>
        {MODES.map(({ mode, labelKey }) => (
          <div key={mode} className={`ws-mode-option${value === mode ? ' active' : ''}`}>
            <button
              type="button"
              className="ws-mode-select"
              aria-pressed={value === mode}
              title={t(labelKey)}
              onClick={() => {
                close();
                setRequested(resolvePendingMode(value, mode));
              }}
            >
              {t(labelKey)}
            </button>
            <button
              type="button"
              className="ws-mode-help-btn"
              aria-label={t('settings.mode.helpAria', { mode: t(labelKey) })}
              aria-expanded={openMode === mode}
              aria-describedby={openMode === mode ? 'ws-mode-popover' : undefined}
              onClick={(e) => {
                e.stopPropagation();
                setPreview(null);
                setPinned(pinned === mode ? null : mode);
              }}
              onMouseEnter={() => setPreview(mode)}
              onMouseLeave={() => setPreview(null)}
              onFocus={(e) => {
                if (e.currentTarget.matches(':focus-visible')) setPreview(mode);
              }}
              onBlur={() => setPreview(null)}
            >
              ?
            </button>
          </div>
        ))}
      </div>
      {openInfo && (
        <div className="ws-mode-popover" id="ws-mode-popover" role="tooltip">
          <div className="ws-mode-popover-title">{t(openInfo.labelKey)}</div>
          <ModeBreakdown mode={openInfo.mode} />
        </div>
      )}
      {pending && (
        <ModeConfirmDialog
          mode={pending}
          onConfirm={() => {
            setRequested(null);
            onChange(pending);
          }}
          onCancel={() => setRequested(null)}
        />
      )}
    </div>
  );
}

export function SettingsTab({
  snapshot,
  hostLocale,
  uiLanguage,
  onChangeLanguage,
  delegationMode,
  onChangeDelegationMode,
  onSaveProfile,
  onTriggerGitHubSync,
  onRefreshClis,
  onRefreshCliStatus,
  onInstallCli,
  onListGitHubProjects,
  onBindGitHubProject,
  onUnbindGitHubProject,
  onDisconnectProject,
  onSelectKnownProject,
  saving,
}: SettingsTabProps) {
  const { t, rawLocale } = useI18n();
  const [provider, setProvider] = useState<WorkerProvider>(snapshot.profiles.defaultProfile.provider);
  const [model, setModel] = useState<string>(snapshot.profiles.defaultProfile.model);
  const [effort, setEffort] = useState<ReasoningEffort>(
    snapshot.profiles.defaultProfile.reasoningEffort
  );
  const cliScanRef = useRef(false);
  const savedRoles = JSON.stringify(snapshot.profiles.roleOverrides ?? {});
  const [roleDrafts, setRoleDrafts] = useState<RoleDrafts>(() => JSON.parse(savedRoles));
  const [rolesOpen, setRolesOpen] = useState(false);
  const configuredRoleCount = ROLES.filter(
    ({ role }) => snapshot.profiles.roleOverrides?.[role]
  ).length;

  // Keyed on the serialized value so the 3s snapshot poll does not discard
  // unsaved edits.
  useEffect(() => {
    setRoleDrafts(JSON.parse(savedRoles));
  }, [savedRoles]);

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
  const [confirming, setConfirming] = useState<'bind' | 'unbind' | null>(null);
  const [selectedProject, setSelectedProject] = useState<string>('');
  const [syncRetrying, setSyncRetrying] = useState(false);

  const hasWorkspace = Boolean(snapshot.state.workspaceRoot);
  const initialized = snapshot.state.initialized !== false && hasWorkspace;
  const bound = snapshot.state.githubProject.enabled && snapshot.state.taskSource === 'github_project';
  const busyCount = snapshot.workers.filter(
    (w) => w.status === 'running' || w.status === 'pending'
  ).length;

  const loadProjects = useCallback(async () => {
    // Listing boards for an uninitialized project would create .workstream/ there.
    if (!initialized) return;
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
  }, [initialized, onListGitHubProjects, snapshot.state.githubProject.projectNumber]);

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

  const modelOptions = useMemo(
    () => buildModelOptions(selectedCli, model),
    [selectedCli, model]
  );

  // Per-model reasoning effort ladder for the default profile form. The
  // choices follow the selected CLI + model and the current value snaps back
  // to the model's default when it is not supported.
  const effortChoices = useMemo(
    () => resolveEffortChoices(selectedCli, model),
    [selectedCli, model]
  );
  useEffect(() => {
    if (!effortChoices.options.some((o) => o.value === effort)) {
      setEffort(effortChoices.defaultEffort as ReasoningEffort);
    }
  }, [effortChoices, effort]);

  const handleProviderChange = (next: WorkerProvider) => {
    setProvider(next);
    const nextCli = snapshot.detectedClis.find((c) => c.provider === next);
    const nextModel = firstModel(nextCli);
    if (nextModel) {
      setModel(nextModel);
      setEffort(resolveEffortChoices(nextCli, nextModel).defaultEffort as ReasoningEffort);
    }
  };

  const handleModelChange = (next: string) => {
    setModel(next);
    const choices = resolveEffortChoices(selectedCli, next);
    if (!choices.options.some((o) => o.value === effort)) {
      setEffort(choices.defaultEffort as ReasoningEffort);
    }
  };

  const setRoleDraft = (role: OverridableRole, selection: WorkerProfileSelection | null) => {
    setRoleDrafts((prev) => {
      const next = { ...prev };
      if (selection) next[role] = selection;
      else delete next[role];
      return next;
    });
  };

  const handleRoleProviderChange = (role: OverridableRole, next: string) => {
    if (next === 'inherit') {
      setRoleDraft(role, null);
      return;
    }
    if (roleDrafts[role]?.provider === next) return;
    const info = snapshot.detectedClis.find((c) => c.provider === next);
    const nextModel = firstModel(info) ?? 'inherit';
    const choices = resolveEffortChoices(info, nextModel);
    const prev = roleDrafts[role]?.reasoningEffort ?? effort;
    setRoleDraft(role, {
      provider: next as WorkerProvider,
      model: nextModel,
      reasoningEffort: choices.options.some((o) => o.value === prev)
        ? prev
        : (choices.defaultEffort as ReasoningEffort),
    });
  };

  const handleSave = () => {
    const roleOverrides: Partial<Record<OverridableRole, WorkerProfileSelection | null>> = {};
    for (const { role } of ROLES) {
      const draft = roleDrafts[role];
      roleOverrides[role] = draft ? { ...draft, model: draft.model.trim() || 'inherit' } : null;
    }
    onSaveProfile({
      defaultProfile: {
        provider,
        model: model.trim() || 'inherit',
        reasoningEffort: effort,
      },
      roleOverrides,
    });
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
  const projectStatus = !workspaceRoot ? 'none' : initialized ? 'active' : 'uninitialized';
  const statusBadge =
    projectStatus === 'active' ? 'ok' : projectStatus === 'uninitialized' ? 'warn' : '';
  const statusLabelKey: MessageKey =
    projectStatus === 'active' ? 'settings.status.active' : projectStatus === 'uninitialized' ? 'settings.status.uninitialized' : 'settings.status.none';

  const selectedTitle =
    projects.find((p) => String(p.number) === selectedProject)?.title ?? `#${selectedProject}`;

  const switchTaskSource = async (action: 'bind' | 'unbind') => {
    setConfirming(null);
    setBinding(true);
    try {
      if (action === 'bind') await onBindGitHubProject(Number(selectedProject));
      else await onUnbindGitHubProject();
    } finally {
      setBinding(false);
    }
  };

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
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className={`ws-badge ${statusBadge}`}>{t(statusLabelKey)}</span>
              {workspaceRoot && onDisconnectProject && (
                <button
                  type="button"
                  className="ws-btn ws-btn-sm"
                  title={t('settings.disconnectHint')}
                  onClick={() => onDisconnectProject()}
                >
                  {t('settings.disconnect')}
                </button>
              )}
            </div>
          </div>
          <div className="ws-mono" style={{ color: 'var(--text-tertiary)', marginTop: 4, fontSize: 11 }}>
            {workspaceRoot ||
              t(snapshot.workspaceBlockedReason ? 'app.nonProjectTitle' : 'settings.waitingContext')}
          </div>
          {!workspaceRoot &&
            onSelectKnownProject &&
            (snapshot.knownProjects?.length ?? 0) > 0 && (
              <div style={{ marginTop: 10 }}>
                <KnownProjectList
                  title={t('app.knownProjects')}
                  projects={snapshot.knownProjects ?? []}
                  onSelect={onSelectKnownProject}
                />
              </div>
            )}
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
          <span>{t('settings.mode.title')}</span>
        </div>
        <ModeSelector value={delegationMode} onChange={onChangeDelegationMode} />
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
                onChange={handleModelChange}
              />
            </div>

            <div className="ws-field">
              <label className="ws-label">{t('settings.effort')}</label>
              <SelectMenu
                align="right"
                value={effort}
                options={effortChoices.options}
                onChange={(val) => setEffort(val as ReasoningEffort)}
              />
            </div>
          </div>

          <button
            type="button"
            className="ws-roles-toggle"
            aria-expanded={rolesOpen}
            onClick={() => setRolesOpen((prev) => !prev)}
          >
            <span className="ws-roles-toggle-label">{t('settings.roles.title')}</span>
            {configuredRoleCount > 0 && (
              <span className="ws-badge">
                {t('settings.roles.configured', { count: configuredRoleCount })}
              </span>
            )}
            <span className="ws-roles-chevron">
              <IconChevronDown />
            </span>
          </button>

          {rolesOpen && (
            <div className="ws-roles-body">
              {ROLES.map(({ role, labelKey }) => {
                const draft = roleDrafts[role];
                return (
                  <div key={role} className="ws-role-card">
                    <div className="ws-role-head">
                      <span className="ws-role-name">{t(labelKey)}</span>
                      <SelectMenu
                        compact
                        align="right"
                        menuWidth={200}
                        value={draft?.provider ?? 'inherit'}
                        options={[
                          { value: 'inherit', label: t('settings.roles.inherit') },
                          ...cliOptions,
                        ]}
                        onChange={(val) => handleRoleProviderChange(role, val)}
                      />
                    </div>
                    {draft && (
                      <div className="ws-role-detail">
                        <SelectMenu
                          compact
                          searchable
                          menuWidth={250}
                          value={draft.model}
                          options={buildModelOptions(
                            snapshot.detectedClis.find((c) => c.provider === draft.provider),
                            draft.model
                          )}
                          onChange={(val) => {
                            const cli = snapshot.detectedClis.find((c) => c.provider === draft.provider);
                            const choices = resolveEffortChoices(cli, val);
                            setRoleDraft(role, {
                              ...draft,
                              model: val,
                              reasoningEffort: choices.options.some((o) => o.value === draft.reasoningEffort)
                                ? draft.reasoningEffort
                                : (choices.defaultEffort as ReasoningEffort),
                            });
                          }}
                        />
                        <SelectMenu
                          compact
                          align="right"
                          menuWidth={120}
                          value={draft.reasoningEffort}
                          options={
                            resolveEffortChoices(
                              snapshot.detectedClis.find((c) => c.provider === draft.provider),
                              draft.model
                            ).options
                          }
                          onChange={(val) =>
                            setRoleDraft(role, {
                              ...draft,
                              reasoningEffort: val as ReasoningEffort,
                            })
                          }
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
            <button
              className="ws-btn primary"
              disabled={saving}
              onClick={handleSave}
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
            const unauthenticated =
              cli.available &&
              cli.provider !== 'antigravity' &&
              cli.authStatus === 'unauthenticated';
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
                  {unauthenticated && cli.loginCommand && (
                    <span className="ws-cli-msg warn">
                      {t('settings.auth.loginHint', { cmd: cli.loginCommand })}
                      <button
                        type="button"
                        className="ws-cli-copy"
                        onClick={() => {
                          void navigator.clipboard?.writeText(cli.loginCommand || '').catch(() => {});
                        }}
                        title={t('settings.copyLoginCmdTitle')}
                      >
                        {t('settings.copyCmd')}
                      </button>
                    </span>
                  )}
                  {!unauthenticated && cli.available && cli.authDetail && (
                    <span className="ws-cli-msg" title={cli.authDetail}>
                      {cli.authDetail}
                    </span>
                  )}
                </div>
                <div className="ws-cli-actions">
                  {!cli.available && installing ? (
                    <button type="button" className="ws-cli-install-btn" disabled>
                      <IconRefresh spin />
                      <span>{t('settings.installing')}</span>
                    </button>
                  ) : !cli.available && hasInstallCommand ? (
                    <button
                      type="button"
                      className="ws-cli-install-btn"
                      onClick={() => onInstallCli(cli.provider)}
                      title={cli.docsUrl || cli.installCommand || undefined}
                    >
                      {errored ? t('settings.retry') : t('settings.install')}
                    </button>
                  ) : !cli.available ? (
                    <span className="ws-badge warn">{t('settings.badge.missing')}</span>
                  ) : unauthenticated ? (
                    <>
                      <span className="ws-badge warn">{t('settings.badge.unauthenticated')}</span>
                      <button
                        type="button"
                        className="ws-cli-install-btn"
                        onClick={() => onRefreshCliStatus()}
                        title={t('settings.auth.recheckHint')}
                      >
                        <IconRefresh />
                        <span>{t('settings.auth.recheck')}</span>
                      </button>
                    </>
                  ) : cli.provider === 'antigravity' ? (
                    <span className="ws-badge ok">{t('settings.badge.builtin')}</span>
                  ) : (
                    <span className="ws-badge ok">{t('settings.badge.ready')}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('settings.taskSource.title')}</span>
        </div>
        <div className="ws-card">
          {initialized && (
            <div style={{ marginBottom: 10 }}>
              <span className="ws-badge info">
                {t(bound ? 'settings.githubProject' : 'settings.taskSource.native')}
              </span>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6, lineHeight: 1.4 }}>
                {t(bound ? 'settings.taskSource.githubDesc' : 'settings.taskSource.nativeDesc')}
              </div>
              {busyCount > 0 && (
                <div className="ws-inline-callout ws-inline-callout-warn" role="status">
                  <span className="ws-inline-callout-text">
                    {t('settings.taskSource.busy', { count: busyCount })}
                  </span>
                </div>
              )}
            </div>
          )}
          {bound ? (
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
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
                <button
                  type="button"
                  className="ws-btn"
                  disabled={binding || busyCount > 0}
                  onClick={() => setConfirming('unbind')}
                >
                  {binding ? t('settings.taskSource.unbinding') : t('settings.taskSource.unbind')}
                </button>
              </div>
            </>
          ) : !initialized ? (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {t(hasWorkspace ? 'settings.taskSource.initFirst' : 'settings.waitingContext')}
            </div>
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
                  type="button"
                  disabled={binding || !selectedProject || busyCount > 0}
                  onClick={() => setConfirming('bind')}
                >
                  {binding ? t('settings.binding') : t('settings.bindProject')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {confirming && (
        <TaskSourceConfirmDialog
          action={confirming}
          project={selectedTitle}
          busyCount={busyCount}
          onConfirm={() => void switchTaskSource(confirming)}
          onCancel={() => setConfirming(null)}
        />
      )}
    </div>
  );
}
