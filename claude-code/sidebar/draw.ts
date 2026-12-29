import { countActiveAgents, getWaveState, workerStatusLabelKey } from '../../ui/utils/agent-groups';
import type { BuiltinTabKey } from '../../ui/types';
import { drawAgents } from './agents';
import { drawFile, drawFiles } from './files';
import { drawInbox, queueOf } from './inbox';
import {
  button, card, column, dim, empty, flexible, icon, isDesktop, listRow, picture, pillButton, press, row, spacer, text, workerIcon, type Node,
  type View,
} from './kit';
import { ICONS, brandSvg } from './icons';
import { drawPrs } from './prs';
import { drawComposer, drawSession } from './session';
import { drawSettings, knownProjects } from './settings';
import type { Tab } from './sidebar';
import { drawTasks } from './tasks';

const OPENABLE: BuiltinTabKey[] = ['prs', 'files', 'settings'];

function tabIcon(v: View, tab: Tab): Node | null {
  if (tab.kind === 'builtin') return icon(v, ICONS[tab.id], '');
  if (tab.kind === 'file') return icon(v, ICONS.files, '');
  const provider = v.sb.sessions.get(tab.workerId)?.worker?.provider;
  return provider ? picture(v, brandSvg(provider), '', null) : null;
}

/** What waits for the person, and otherwise what runs. */
function tabCounts({ sb }: View) {
  const { runningCount, waitingCount } = countActiveAgents(sb.snapshot);
  return { waitingCount, inbox: queueOf(sb).length, agents: waitingCount || runningCount };
}

function tabBar(v: View): Node {
  const { sb } = v;
  const { t } = sb;
  const { waitingCount, inbox, agents } = tabCounts(v);
  const count = (tab: Tab): string => {
    if (tab.id === 'agents' && agents > 0) return ` ${agents}`;
    return tab.id === 'inbox' && inbox > 0 ? ` ${inbox}` : '';
  };
  return column(v, [
    row(v, sb.tabs.map((tab) => {
      const on = tab.id === sb.activeTab.id;
      const label = `${tab.kind === 'builtin' ? t(`tab.${tab.id}`) : tab.title}${count(tab)}`;
      const alert = tab.id === 'inbox' ? inbox > 0 : tab.id === 'agents' && waitingCount > 0;
      const shown = text(v, label.length > 24 ? `${label.slice(0, 23)}…` : label, {
        ...(on ? { weight: 'semibold', ...(!isDesktop(v) && { underline: true }) } : { dimColor: true }),
        ...(alert && { color: 'warning' }),
      });
      return row(v, [
        isDesktop(v)
          ? pillButton(v, `tab:${tab.id}`, label, () => sb.select(tab.id), { on, children: [tabIcon(v, tab), shown] })
          : v.el.Button({ key: `tab:${tab.id}`, label, plain: true, onPress: press(v, () => sb.select(tab.id)), children: [shown] }),
        !sb.isPinned(tab.id) && pillButton(v, `close:${tab.id}`, '×', () => sb.close(tab.id)),
      ], { columnGap: 0 });
    }), { flexWrap: 'wrap', columnGap: isDesktop(v) ? 'xs' : 2 }),
    row(v, OPENABLE.filter((id) => !sb.tabs.some((tab) => tab.id === id)).map((id) =>
      pillButton(v, `open:${id}`, `+ ${t(`tab.${id}`)}`, () => sb.open(id))
    ), { columnGap: 2 }),
  ]);
}

/** Tasks under way right now, one press from their sessions. */
function wave(v: View): Node | null {
  const { sb } = v;
  const { t } = sb;
  const { activeWorkers, hasFailed, visible } = getWaveState(sb.snapshot);
  const [only] = activeWorkers;
  if (!visible || !only || sb.activeTab.kind === 'session') return null;
  const done = activeWorkers.filter((w) => w.status === 'completed').length;
  const label = activeWorkers.length > 1 ? t('wave.waveProgress', { done, total: activeWorkers.length })
    : t(hasFailed ? 'wave.failedTask' : 'wave.runningTask', { taskId: only.taskId });
  return column(v, [
    listRow(v, 'wave', label, {
      lead: [text(v, '●', { color: hasFailed ? 'error' : 'suggestion' })],
      title: flexible(v, label, { size: 'footnote' }),
      trail: [dim(v, sb.waveOpen ? '▾' : '▸')],
      act: () => {
        sb.waveOpen = !sb.waveOpen;
      },
    }),
    ...(sb.waveOpen ? activeWorkers.map((w) => listRow(v, `wave:${w.workerId}`, w.title, {
      lead: [workerIcon(v, w), dim(v, w.taskId, { mono: true })],
      title: flexible(v, w.title),
      trail: [dim(v, t(workerStatusLabelKey(w.status)))],
      act: () => sb.openSession(w),
    })) : []),
  ]);
}

function gate(v: View): Node | null {
  const { sb } = v;
  const { snapshot, t } = sb;
  const { workspaceRoot, initialized, title } = snapshot.state;
  if (snapshot.workspaceBlockedReason) {
    return column(v, [
      card(v, [
        text(v, t('app.nonProjectTitle'), { weight: 'semibold' }),
        dim(v, t('app.nonProjectDesc')),
        row(v, [button(v, 'gate-settings', t('session.openSettings'), () => sb.open('settings'))]),
      ]),
      knownProjects(v),
    ], { rowGap: 1 });
  }
  if (!workspaceRoot) {
    return column(v, [
      card(v, [
        text(v, t('app.connectTitle'), { weight: 'semibold' }),
        row(v, [button(v, 'gate-connect', t('app.connect'), () => sb.run(sb.connect()), { variant: 'primary' })]),
      ]),
      knownProjects(v),
    ], { rowGap: 1 });
  }
  if (initialized !== false) return null;
  return card(v, [
    text(v, t('app.initTitle'), { weight: 'semibold' }),
    dim(v, title),
    dim(v, workspaceRoot, { mono: true }),
    row(v, [button(v, 'gate-init', t('app.init'), () => sb.run(sb.init(workspaceRoot)), { variant: 'primary' })]),
  ]);
}

function content(v: View, tab: Tab): Node {
  const { sb } = v;
  if (tab.kind === 'session') return drawSession(v, tab.workerId);
  if (tab.kind === 'file') return drawFile(v, tab.path);
  if (!sb.hydrated) return empty(v, sb.error ?? sb.t('app.loading'));
  if (tab.id === 'settings') return drawSettings(v);
  const closed = gate(v);
  if (closed) return closed;
  switch (tab.id) {
    case 'agents':
      return drawAgents(v);
    case 'inbox':
      return drawInbox(v);
    case 'prs':
      return drawPrs(v);
    case 'files':
      return drawFiles(v);
    default:
      return drawTasks(v);
  }
}

/**
 * One row above the prompt that opens the sidebar. Claude Code gives a mod no place in its menus,
 * and a pane that opens by itself waits, unseen, while the window is narrow. A press always shows it.
 */
export function drawLauncher(v: View, open: () => void, below?: Node | null): Node {
  const { sb } = v;
  const { t } = sb;
  const { waitingCount, inbox, agents } = tabCounts(v);
  const counts = [
    agents > 0 && text(v, `${t('tab.agents')} ${agents}`, { size: 'footnote', ...(waitingCount > 0 ? { color: 'warning' } : { dimColor: true }) }),
    inbox > 0 && text(v, `${t('tab.inbox')} ${inbox}`, { size: 'footnote', color: 'warning' }),
  ];
  const bar = row(v, [
    icon(v, ICONS.logo, ''),
    text(v, 'Workstream', { weight: 'semibold' }),
    ...counts,
    spacer(v),
    button(v, 'launcher-open', t('app.openSidebar'), open),
    button(v, 'launcher-dismiss', '×', () => {
      sb.launcherDismissed = true;
    }, { plain: true, dimColor: true }),
  ]);
  return below ? column(v, [below, bar]) : bar;
}

export function drawSidebar(v: View): Node {
  const { sb } = v;
  const tab = sb.activeTab;
  return column(v, [
    tabBar(v),
    wave(v),
    sb.hydrated && sb.error && text(v, sb.error, { color: 'error', size: 'footnote', maxLines: 2 }),
    // The terminal keeps what is above and below this box in place. The desktop app ignores
    // `overflowY` for now and scrolls the whole pane.
    column(v, [content(v, tab)], { overflowY: 'scroll' }),
    tab.kind === 'session' && drawComposer(v, tab.workerId),
  ], { rowGap: 'xs' });
}
