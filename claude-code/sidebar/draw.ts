import { countActiveAgents, getWaveState, workerStatusLabelKey } from '../../ui/utils/agent-groups';
import type { BuiltinTabKey } from '../../ui/types';
import { drawAgents } from './agents';
import { drawFile, drawFiles } from './files';
import { drawInbox, queueOf } from './inbox';
import {
  button, card, column, dim, empty, flexible, listRow, press, row, text, workerGlyph, type Node, type View,
} from './kit';
import { drawPrs } from './prs';
import { drawComposer, drawSession } from './session';
import { drawSettings, knownProjects } from './settings';
import type { Tab } from './sidebar';
import { drawTasks } from './tasks';

const OPENABLE: BuiltinTabKey[] = ['prs', 'files', 'settings'];

function tabBar(v: View): Node {
  const { sb } = v;
  const { t, snapshot } = sb;
  const { runningCount, waitingCount } = countActiveAgents(snapshot);
  const inbox = queueOf(sb).length;
  const count = (tab: Tab): string => {
    if (tab.id === 'agents' && waitingCount + runningCount > 0) return ` ${waitingCount || runningCount}`;
    return tab.id === 'inbox' && inbox > 0 ? ` ${inbox}` : '';
  };
  return column(v, [
    row(v, sb.tabs.map((tab) => {
      const on = tab.id === sb.activeTab.id;
      const label = `${tab.kind === 'builtin' ? t(`tab.${tab.id}`) : tab.title}${count(tab)}`;
      const alert = tab.id === 'inbox' ? inbox > 0 : tab.id === 'agents' && waitingCount > 0;
      return row(v, [
        v.el.Button({
          key: `tab:${tab.id}`,
          label,
          plain: true,
          onPress: press(v, () => sb.select(tab.id)),
          children: [
            text(v, label.length > 24 ? `${label.slice(0, 23)}…` : label, {
              ...(on ? { weight: 'semibold', underline: true } : { dimColor: true }),
              ...(alert && { color: 'warning' }),
            }),
          ],
        }),
        !sb.isPinned(tab.id) && button(v, `close:${tab.id}`, '×', () => sb.close(tab.id), { plain: true, dimColor: true }),
      ], { columnGap: 0 });
    }), { flexWrap: 'wrap', columnGap: 2 }),
    row(v, OPENABLE.filter((id) => !sb.tabs.some((tab) => tab.id === id)).map((id) =>
      button(v, `open:${id}`, `+ ${t(`tab.${id}`)}`, () => sb.open(id), { plain: true, dimColor: true })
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
      lead: [workerGlyph(v, w), dim(v, w.taskId, { mono: true })],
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
