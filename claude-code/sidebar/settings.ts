import { LOCALE_NATIVE_LABELS, SUPPORTED_LOCALES, formatTimeShort, resolveLocale, type UiLanguagePreference } from '../../ui/i18n/translate';
import type { DelegationMode, DetectedCliInfo, ReasoningEffort, WorkerProfileSelection, WorkerProvider } from '../../ui/types';
import { bestAvailableCli, buildModelOptions, firstModel, resolveEffortChoices } from '../../ui/utils/cli-models';
import { MODES, resolvePendingMode } from '../../ui/utils/delegation-mode';
import { WORKER_ROLES, workerRoleLabelKey } from '../../ui/utils/worker-roles';
import { brandSvg } from './icons';
import type { OverridableRole, RoleDrafts } from './sidebar';
import {
  badge, button, buttonWhen, callout, card, chevron, column, confirmation, dim, flexible, listRow, picture, pillButton, row, sectionTitle,
  segmented, select, text,
  type Node, type Tone, type View,
} from './kit';

export function knownProjects(v: View): Node | null {
  const { sb } = v;
  const projects = sb.snapshot.knownProjects ?? [];
  if (projects.length === 0) return null;
  return column(v, [
    sectionTitle(v, sb.t('app.knownProjects')),
    ...projects.map((p) => listRow(v, `known:${p.workspaceRoot}`, p.title, {
      title: flexible(v, p.title),
      under: dim(v, p.workspaceRoot, { mono: true, wrap: 'truncate-start' }),
      act: () => sb.run(sb.bind(p.workspaceRoot)),
    })),
  ]);
}

function project(v: View): Node {
  const { sb } = v;
  const { snapshot, t } = sb;
  const { workspaceRoot, initialized, title } = snapshot.state;
  const [label, tone]: [string, Tone | undefined] = !workspaceRoot ? [t('settings.status.none'), undefined]
    : initialized ? [t('settings.status.active'), 'success'] : [t('settings.status.uninitialized'), 'warning'];
  return card(v, [
    row(v, [
      flexible(v, title || 'Workstream', { weight: 'semibold' }),
      badge(v, label, tone),
      workspaceRoot && button(v, 'disconnect', t('settings.disconnect'), () => sb.disconnect()),
    ]),
    dim(v, workspaceRoot || t(snapshot.workspaceBlockedReason ? 'app.nonProjectTitle' : 'settings.waitingContext'), { mono: true }),
    snapshot.requiresProjectConfirmation && workspaceRoot &&
      button(v, 'confirm-project', t('app.connectTitle'), () => sb.run(sb.bind(workspaceRoot))),
    !workspaceRoot && button(v, 'connect-project', t('app.connect'), () => sb.run(sb.connect())),
    !workspaceRoot && knownProjects(v),
  ]);
}

function language(v: View): Node {
  const { sb } = v;
  const { t } = sb;
  return card(v, [
    select(v, 'language', sb.languagePreference, [
      { value: 'auto', label: t('settings.languageAuto', { locale: LOCALE_NATIVE_LABELS[resolveLocale(sb.systemLocale)] }) },
      ...SUPPORTED_LOCALES.map((value) => ({ value, label: LOCALE_NATIVE_LABELS[value] })),
    ], (value) => sb.run(sb.changeLanguage(value as UiLanguagePreference))),
    dim(v, t('settings.languageHint')),
  ]);
}

function modeBreakdown(v: View, mode: DelegationMode): Node {
  const { t } = v.sb;
  const info = MODES.find((m) => m.mode === mode)!;
  return column(v, [
    text(v, t(info.summaryKey), { size: 'footnote' }),
    ...info.stages.map((stage) => column(v, [
      row(v, [
        text(v, t(stage.labelKey), { size: 'footnote', weight: 'semibold' }),
        ...stage.roles.map((role) => badge(v, t(role === 'orchestrator' ? 'settings.roles.orchestrator' : workerRoleLabelKey(role)))),
      ]),
      dim(v, t(stage.noteKey, { count: info.autoRetries })),
    ])),
  ], { rowGap: 'xs' });
}

function modes(v: View): Node {
  const { sb } = v;
  const { settings: view, delegationMode: current, t } = sb;
  const pending = resolvePendingMode(current, view.requestedMode);
  const labelOf = (mode: DelegationMode) => t(MODES.find((m) => m.mode === mode)!.labelKey);
  return column(v, [
    segmented(v, MODES.map(({ mode }) => ({
      key: `mode:${mode}`,
      label: labelOf(mode),
      on: mode === current,
      act: () => {
        view.modeHelp = null;
        view.requestedMode = resolvePendingMode(current, mode);
      },
      after: pillButton(v, `mode-help:${mode}`, '?', () => {
        view.modeHelp = view.modeHelp === mode ? null : mode;
      }, { on: view.modeHelp === mode }),
    }))),
    view.modeHelp && card(v, [text(v, labelOf(view.modeHelp), { weight: 'semibold' }), modeBreakdown(v, view.modeHelp)]),
    pending && confirmation(
      v, 'mode', t('settings.mode.confirm.title', { mode: labelOf(pending) }), [modeBreakdown(v, pending)],
      () => {
        view.requestedMode = null;
        sb.run(sb.changeMode(pending));
      },
      () => {
        view.requestedMode = null;
      }
    ),
  ], { rowGap: 'xs' });
}

function cliOptions(v: View) {
  const { t, snapshot } = v.sb;
  return snapshot.detectedClis.map((cli) => ({
    value: cli.provider as string,
    label: `${cli.label} · ${t(!cli.available ? 'settings.badge.missing' : cli.provider === 'antigravity' ? 'settings.badge.builtin' : 'settings.badge.ready')}`,
  }));
}

/** Keeps the effort when the model takes it, and otherwise uses that model's default. */
function withModel(cli: DetectedCliInfo | undefined, profile: WorkerProfileSelection, model: string): WorkerProfileSelection {
  const { options, defaultEffort } = resolveEffortChoices(cli, model);
  const keep = options.some((o) => o.value === profile.reasoningEffort);
  return { ...profile, model, reasoningEffort: keep ? profile.reasoningEffort : (defaultEffort as ReasoningEffort) };
}

function defaultWorker(v: View): Node {
  const { sb } = v;
  const { settings: view, snapshot, t } = sb;
  const saved = snapshot.profiles;
  const cliOf = (provider: string) => snapshot.detectedClis.find((c) => c.provider === provider);
  const drawn = view.profile ?? saved.defaultProfile;
  const cli = cliOf(drawn.provider);
  const profile = withModel(cli, drawn, drawn.model);
  const roles: RoleDrafts = view.roles ?? saved.roleOverrides ?? {};
  const missing = cli && !cli.available ? cli : null;
  const fallback = missing ? bestAvailableCli(snapshot.detectedClis) : null;
  const configured = WORKER_ROLES.filter((role) => saved.roleOverrides?.[role]).length;

  const edit = (next: WorkerProfileSelection) => {
    view.profile = next;
  };
  const editRole = (role: OverridableRole, next: WorkerProfileSelection | undefined) => {
    view.roles = { ...roles, [role]: next };
  };
  const changeProvider = (provider: string) => {
    const next = cliOf(provider);
    const model = firstModel(next) ?? profile.model;
    edit({
      provider: provider as WorkerProvider,
      model,
      reasoningEffort: resolveEffortChoices(next, model).defaultEffort as ReasoningEffort,
    });
  };

  const roleCard = (role: OverridableRole) => {
    const draft = roles[role];
    const roleCli = draft && cliOf(draft.provider);
    return column(v, [
      select(v, `role:${role}`, draft?.provider ?? 'inherit',
        [{ value: 'inherit', label: t('settings.roles.inherit') }, ...cliOptions(v)],
        (provider) => {
          if (provider === 'inherit') return editRole(role, undefined);
          const next = cliOf(provider);
          const base = { provider: provider as WorkerProvider, model: '', reasoningEffort: draft?.reasoningEffort ?? profile.reasoningEffort };
          editRole(role, withModel(next, base, firstModel(next) ?? 'inherit'));
        }, t(workerRoleLabelKey(role))),
      draft && row(v, [
        select(v, `role-model:${role}`, draft.model, buildModelOptions(roleCli, draft.model),
          (model) => editRole(role, withModel(roleCli, draft, model))),
        select(v, `role-effort:${role}`, draft.reasoningEffort, resolveEffortChoices(roleCli, draft.model).options,
          (effort) => editRole(role, { ...draft, reasoningEffort: effort as ReasoningEffort })),
      ], { flexWrap: 'wrap', paddingLeft: 2 }),
    ]);
  };

  return card(v, [
    select(v, 'default-cli', profile.provider, cliOptions(v), changeProvider, t('settings.cli')),
    missing && callout(v, t('settings.cliMissing', { cli: missing.label }), 'warning', [
      missing.installCommand && button(v, 'default-install', t('settings.installNamed', { cli: missing.label }), () => sb.run(sb.installCli(missing.provider))),
      fallback && button(v, 'default-switch', t('settings.switchTo', { cli: fallback.label }), () => changeProvider(fallback.provider)),
    ]),
    row(v, [
      select(v, 'default-model', profile.model, buildModelOptions(cli, profile.model), (model) => edit(withModel(cli, profile, model)), t('settings.model')),
      select(v, 'default-effort', profile.reasoningEffort, resolveEffortChoices(cli, profile.model).options,
        (effort) => edit({ ...profile, reasoningEffort: effort as ReasoningEffort }), t('settings.effort')),
    ], { flexWrap: 'wrap' }),
    listRow(v, 'roles', t('settings.roles.title'), {
      lead: [chevron(v, !view.rolesOpen)],
      title: flexible(v, t('settings.roles.title')),
      trail: [configured > 0 && badge(v, t('settings.roles.configured', { count: configured }))],
      act: () => {
        view.rolesOpen = !view.rolesOpen;
      },
    }),
    ...(view.rolesOpen ? WORKER_ROLES.map(roleCard) : []),
    row(v, [
      buttonWhen(v, !sb.saving, 'save', t(sb.saving ? 'settings.saving' : 'settings.save'),
        () => sb.run(sb.saveProfile(profile, roles)), { variant: 'primary' }),
    ], { justifyContent: 'flex-end' }),
  ]);
}

function localClis(v: View): Node {
  const { sb } = v;
  const { t } = sb;
  const cliRow = (cli: DetectedCliInfo) => {
    const signedOut = cli.available && cli.provider !== 'antigravity' && cli.authStatus === 'unauthenticated';
    const state = !cli.available
      ? cli.installState === 'installing' ? dim(v, t('settings.installing'))
        : cli.installCommand
          ? button(v, `install:${cli.provider}`, t(cli.installState === 'error' ? 'settings.retry' : 'settings.install'), () => sb.run(sb.installCli(cli.provider)))
          : badge(v, t('settings.badge.missing'), 'warning')
      : signedOut ? badge(v, t('settings.badge.unauthenticated'), 'warning')
      : badge(v, t(cli.provider === 'antigravity' ? 'settings.badge.builtin' : 'settings.badge.ready'), 'success');
    const copyable = signedOut ? cli.loginCommand : cli.installState === 'error' ? cli.installCommand : null;
    return column(v, [
      row(v, [picture(v, brandSvg(cli.provider), '', null), text(v, cli.label), flexible(v, cli.version ? `v${cli.version}` : '', { dimColor: true, size: 'footnote' }), state]),
      cli.installMessage && text(v, cli.installMessage, { size: 'footnote', ...(cli.installState === 'error' ? { color: 'error' } : { dimColor: true }) }),
      signedOut && cli.loginCommand && text(v, t('settings.auth.loginHint', { cmd: cli.loginCommand }), { size: 'footnote', color: 'warning' }),
      !signedOut && cli.available && cli.authDetail && dim(v, cli.authDetail),
      row(v, [
        copyable && button(v, `copy:${cli.provider}`, t('settings.copyCmd'), () => sb.run(sb.copy(copyable)), { plain: true, dimColor: true }),
        signedOut && button(v, `recheck:${cli.provider}`, `↻ ${t('settings.auth.recheck')}`, () => sb.run(sb.refreshCliStatus()), { plain: true, dimColor: true }),
      ]),
    ]);
  };
  return card(v, sb.snapshot.detectedClis.map(cliRow));
}

function taskSource(v: View): Node {
  const { sb } = v;
  const { snapshot, settings: view, t } = sb;
  const { githubProject: gh, taskSource: source, workspaceRoot, initialized } = snapshot.state;
  const bound = gh.enabled && source === 'github_project';
  const busy = snapshot.workers.filter((w) => w.status === 'running' || w.status === 'pending').length;
  const chosen = view.projects?.find((p) => String(p.number) === view.selectedProject);

  if (view.confirming) {
    const action = view.confirming;
    return confirmation(
      v, 'source', t(`settings.taskSource.confirm.${action}Title`, { project: chosen?.title ?? `#${view.selectedProject}` }),
      [
        dim(v, `• ${t(`settings.taskSource.confirm.${action}Isolation`)}`),
        dim(v, `• ${t(`settings.taskSource.confirm.${action}Sync`)}`),
        busy > 0 && callout(v, t('settings.taskSource.busy', { count: busy }), 'warning'),
      ],
      () => sb.run(sb.switchTaskSource(action)),
      () => {
        view.confirming = null;
      },
      busy === 0
    );
  }

  const idle = !view.binding && busy === 0;
  const body: Array<Node | null | false | undefined | ''> = bound ? [
    row(v, [
      flexible(v, gh.projectTitle || `Project #${gh.projectNumber}`, { weight: 'semibold' }),
      badge(v, t('settings.connected'), 'success'),
    ]),
    dim(v, `${gh.owner}/${gh.repo} #${gh.projectNumber}`, { mono: true }),
    gh.lastError && callout(v, gh.lastError, 'error', [
      buttonWhen(v, !view.syncing, 'sync-retry', t(view.syncing ? 'settings.retrying' : 'settings.retry'), () => sb.run(sb.syncGitHub())),
    ]),
    dim(v, gh.syncing ? t('settings.syncing')
      : gh.lastSyncedAt ? `${t('settings.autoSync')} · ${t('settings.synced', { time: formatTimeShort(gh.lastSyncedAt, sb.locale.rawLocale) })}`
      : t('settings.autoSyncEnabled')),
    row(v, [
      buttonWhen(v, idle, 'unbind', t(view.binding ? 'settings.taskSource.unbinding' : 'settings.taskSource.unbind'), () => {
        view.confirming = 'unbind';
      }),
    ], { justifyContent: 'flex-end' }),
  ] : !sb.editable ? [
    dim(v, t(workspaceRoot && !initialized ? 'settings.taskSource.initFirst' : 'settings.waitingContext')),
  ] : !view.projects || view.projects.length === 0 ? [
    dim(v, t(view.projectsLoading ? 'settings.loadingProjects' : 'settings.noProjects')),
    !view.projectsLoading && button(v, 'projects-reload', t('settings.checkAgain'), () => sb.run(sb.loadProjects())),
  ] : [
    select(v, 'project', view.selectedProject,
      view.projects.map((p) => ({ value: String(p.number), label: `${p.title} #${p.number}${p.closed ? ` · ${t('settings.badge.closed')}` : ''}` })),
      (value) => {
        view.selectedProject = value;
      }, t('settings.project')),
    row(v, [
      buttonWhen(v, idle && Boolean(chosen), 'bind', t(view.binding ? 'settings.binding' : 'settings.bindProject'), () => {
        view.confirming = 'bind';
      }, { variant: 'primary' }),
    ], { justifyContent: 'flex-end' }),
  ];

  return card(v, [
    initialized && row(v, [badge(v, t(bound ? 'settings.githubProject' : 'settings.taskSource.native'), 'suggestion')]),
    initialized && dim(v, t(bound ? 'settings.taskSource.githubDesc' : 'settings.taskSource.nativeDesc')),
    initialized && busy > 0 && callout(v, t('settings.taskSource.busy', { count: busy }), 'warning'),
    ...body,
  ]);
}

export function drawSettings(v: View): Node {
  const { sb } = v;
  const { t } = sb;
  const section = (title: string, body: Node) => column(v, [sectionTitle(v, title), body]);
  return column(v, [
    section(t('settings.project'), project(v)),
    section(t('settings.language'), language(v)),
    !sb.snapshot.state.initialized && dim(v, t('settings.initFirst')),
    sb.editable && section(t('settings.mode.title'), modes(v)),
    sb.editable && section(t('settings.defaultWorker'), defaultWorker(v)),
    section(t('settings.localClis'), localClis(v)),
    section(t('settings.taskSource.title'), taskSource(v)),
  ], { rowGap: 1 });
}
