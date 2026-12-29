import { countActiveAgents, getWaveState, workerStatusLabelKey } from '../../ui/utils/agent-groups';
import type { BuiltinTabKey } from '../../ui/types';
import { drawAgents } from './agents';
import { drawFile, drawFiles } from './files';
import { drawInbox, queueOf } from './inbox';
import {
  button, callout, card, chevron, clip, column, dim, empty, flexible, icon, iconButton, isDesktop, listRow, picture, pillButton, press, row, spacer, text, workerIcon, type Node,
  type View,
} from './kit';
import { ICONS, brandSvg } from './icons';
import { drawPrs } from './prs';
import { drawComposer, drawSession } from './session';
import { drawSettings, knownProjects } from './settings';
import type { Tab } from './sidebar';
import { drawTasks } from './tasks';

const VIEWS: BuiltinTabKey[] = ['tasks', 'agents', 'prs', 'files', 'inbox', 'settings'];
const MAX_TAB_LABEL = 16;
/** With more tabs than this, only the open one keeps its name, so that it stays in sight. */
const MAX_NAMED_TABS = 4;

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
  const strip = sb.tabs.map((tab) => {
    const on = tab.id === sb.activeTab.id;
    const tally = count(tab);
    const label = `${tab.kind === 'builtin' ? t(`tab.${tab.id}`) : tab.title}${tally}`;
    const mark = tabIcon(v, tab);
    const named = on || !mark || sb.tabs.length <= MAX_NAMED_TABS;
    const alert = tab.id === 'inbox' ? inbox > 0 : tab.id === 'agents' && waitingCount > 0;
    const shown = text(v, label.length > MAX_TAB_LABEL ? `${label.slice(0, MAX_TAB_LABEL - 1)}…` : label, {
      wrap: 'truncate-end',
      ...(on ? { weight: 'semibold', ...(!isDesktop(v) && { underline: true }) } : { dimColor: true }),
      ...(alert && { color: 'warning' }),
    });
    return row(v, [
      isDesktop(v)
        ? pillButton(v, `tab:${tab.id}`, label, () => sb.select(tab.id), { on, children: named ? [mark, shown] : [mark, tally && text(v, tally.trim(), alert ? { color: 'warning' } : { dimColor: true })] })
        : v.el.Button({ key: `tab:${tab.id}`, label, plain: true, onPress: press(v, () => sb.select(tab.id)), children: [shown] }),
      !sb.isPinned(tab.id) && iconButton(v, `close:${tab.id}`, ICONS.close, t('tabbar.closeTab'), () => sb.close(tab.id)),
    ], { columnGap: 0, flexShrink: 0 });
  });
  // One line, as in Antigravity. Tabs that do not fit scroll sideways where the app can.
  return row(v, [
    v.el.Box({
      flexDirection: 'row', flexGrow: 1, flexShrink: 1, minWidth: 0, alignItems: 'center', children: strip,
      ...(isDesktop(v) ? { overflowX: 'scroll', columnGap: 0 } : { flexWrap: 'wrap', columnGap: 2 }),
    }),
    iconButton(v, 'tab-menu', ICONS.plus, t('tabbar.openView'), () => {
      sb.menuOpen = !sb.menuOpen;
    }, sb.menuOpen, false),
  ]);
}

/** What the plus button lists. It pushes the view down, because a floating box cannot follow the theme. */
function viewMenu(v: View): Node | null {
  const { sb } = v;
  const { t } = sb;
  if (!sb.menuOpen) return null;
  return card(v, VIEWS.map((id) => listRow(v, `open:${id}`, t(`tab.${id}`), {
    lead: [icon(v, ICONS[id], '')],
    title: v.el.Box({
      flexDirection: 'column', flexGrow: 1, flexShrink: 1, minWidth: 0,
      children: [text(v, t(`tab.${id}`), { weight: 'medium' }), dim(v, t(`tabbar.${id}Desc`), { wrap: 'truncate-end' })],
    }),
    trail: [sb.tabs.some((tab) => tab.id === id) && dim(v, t('tabbar.open'))],
    act: () => sb.open(id),
  })));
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
      trail: [chevron(v, !sb.waveOpen)],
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

/** Stands in when Claude Code refuses a view, so that the other tabs stay in reach. */
export function drawBroken(v: View, reason: string): Node {
  return column(v, [tabBar(v), viewMenu(v), callout(v, clip(reason, 1_000), 'error')], { rowGap: 'xs' });
}

export function drawSidebar(v: View): Node {
  const { sb } = v;
  const tab = sb.activeTab;
  return column(v, [
    tabBar(v),
    viewMenu(v),
    wave(v),
    sb.hydrated && sb.error && text(v, sb.error, { color: 'error', size: 'footnote', maxLines: 2 }),
    // The terminal keeps what is above and below this box in place. The desktop app ignores
    // `overflowY` for now and scrolls the whole pane.
    column(v, [content(v, tab)], { overflowY: 'scroll' }),
    tab.kind === 'session' && drawComposer(v, tab.workerId),
  ], { rowGap: 'xs' });
}
