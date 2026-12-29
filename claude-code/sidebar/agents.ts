import type { WorkerRunMeta } from '../../ui/types';
import {
  TIME_WINDOW_LABEL_KEYS,
  TIME_WINDOW_OPTIONS,
  agentGroupingContext,
  computeAgentGroups,
  type TimeWindow,
} from '../../ui/utils/agent-groups';
import { extractPrNumber, relativeTime } from '../../ui/utils/format';
import { stripDuplicatedRolePrefix, workerRoleLabelKey } from '../../ui/utils/worker-roles';
import {
  button, capped, column, dim, empty, flexible, icon, iconButton, isDesktop, listRow, roleBadge, row, search, sectionHead, select, text,
  toggle, workerIcon, type Node, type View,
} from './kit';
import { ICONS } from './icons';

const EMPTY_KEYS = { idle: 'agents.empty.idle', archived: 'agents.empty.archived' } as const;

function actions(v: View, worker: WorkerRunMeta, archived: boolean): Node {
  const { sb } = v;
  const { t } = sb;
  const { workerId, status } = worker;
  const done = status === 'completed' || status === 'failed';
  return row(v, [
    button(v, `agent-open:${workerId}`, t('agents.menu.openSession'), () => sb.openSession(worker)),
    status === 'running' && button(v, `agent-stop:${workerId}`, t('agents.menu.stop'), () => sb.run(sb.interrupt(workerId))),
    done && !worker.orchestratorNotified && !sb.reporting.has(workerId) &&
      button(v, `agent-report:${workerId}`, t('agents.menu.report'), () => sb.run(sb.report(worker)), { variant: 'primary' }),
    worker.failureReason === 'cli_not_found' &&
      button(v, `agent-settings:${workerId}`, t('agents.menu.openSettings'), () => sb.open('settings')),
    button(v, `agent-archive:${workerId}`, t(archived ? 'agents.menu.unarchive' : 'agents.menu.archive'), () =>
      sb.run(sb.archive(workerId, !archived))
    ),
  ], { flexWrap: 'wrap', paddingLeft: 2, paddingBottom: 'xs' });
}

export function drawAgents(v: View): Node {
  const { sb } = v;
  const { snapshot, agents: view, t } = sb;
  const { taskStatusMap, waitingTaskSet } = agentGroupingContext(snapshot);
  const prs = new Map(
    snapshot.tasks.map((task) => [task.id, task.links.flatMap((l) => ('pr_url' in l ? [extractPrNumber(l.pr_url)] : []))])
  );
  const q = view.query.text.trim().toLowerCase();
  const workers = snapshot.workers.filter((w) =>
    [w.title, w.taskId, w.provider, w.model].some((value) => value.toLowerCase().includes(q))
  );
  const { groups } = computeAgentGroups(workers, taskStatusMap, waitingTaskSet, view.idleWindow, view.archivedWindow, t);
  const windows = TIME_WINDOW_OPTIONS.map((value) => ({ value, label: t(TIME_WINDOW_LABEL_KEYS[value]) }));

  const windowPicker = (key: 'idle' | 'archived') =>
    select(v, `window-${key}`, key === 'idle' ? view.idleWindow : view.archivedWindow, windows, (value) => {
      if (key === 'idle') view.idleWindow = value as TimeWindow;
      else view.archivedWindow = value as TimeWindow;
      view.collapsed.delete(key);
    });

  const agentRow = (worker: WorkerRunMeta, group: (typeof groups)[number]) => {
    const { workerId } = worker;
    const title = stripDuplicatedRolePrefix(worker.title);
    const missing = worker.failureReason === 'cli_not_found';
    const cli = snapshot.detectedClis.find((c) => c.provider === worker.provider)?.label || worker.provider;
    const [pr, ...more] = prs.get(worker.taskId) ?? [];
    return [
      row(v, [
        v.el.Box({
          flexGrow: 1, flexShrink: 1, minWidth: 0, flexDirection: 'column',
          children: [
            listRow(v, `agent:${workerId}`, title, {
              lead: [workerIcon(v, worker, group.key === 'waiting'), roleBadge(v, t(workerRoleLabelKey(worker.role)), worker.role)],
              title: flexible(v, title),
              trail: [
                pr && icon(v, ICONS.prMerged, ''),
                pr && dim(v, `${pr}${more.length > 0 ? ` +${more.length}` : ''}`),
                !isDesktop(v) && dim(v, worker.provider),
                dim(v, relativeTime(worker.updatedAt || worker.createdAt), { tabular: true }),
              ],
              under: missing ? text(v, t('agents.cliMissing', { cli }), { color: 'warning', size: 'footnote' })
                : group.tone === 'active' && worker.latestActivity
                  ? dim(v, worker.latestActivity, { wrap: 'truncate-end' }) : null,
              act: () => sb.openSession(worker),
            }),
          ],
        }),
        iconButton(v, `agent-menu:${workerId}`, ICONS.more, title, () => {
          view.menu = view.menu === workerId ? null : workerId;
        }, view.menu === workerId),
      ]),
      view.menu === workerId && actions(v, worker, group.key === 'archived'),
    ];
  };

  return column(v, [
    search(v, 'agents-search', view.query, t('agents.searchPlaceholder')),
    ...(groups.length === 0 ? [empty(v, t('agents.empty'))] : groups.map((group) => {
      const closed = view.collapsed.has(group.key);
      const filterable = group.key === 'idle' || group.key === 'archived' ? group.key : null;
      return column(v, [
        row(v, [
          v.el.Box({
            flexGrow: 1, flexDirection: 'column',
            children: [sectionHead(v, `agents:${group.key}`, group.label, group.items.length, closed, () => toggle(view.collapsed, group.key), { bare: true })],
          }),
          filterable && windowPicker(filterable),
        ], { justifyContent: 'space-between' }),
        ...(closed ? []
          : group.items.length === 0 && filterable ? [dim(v, t(EMPTY_KEYS[filterable]))]
          : capped(v, `agents:${group.key}`, group.items, (worker) => agentRow(worker, group))),
      ]);
    })),
  ], { rowGap: 'xs' });
}
