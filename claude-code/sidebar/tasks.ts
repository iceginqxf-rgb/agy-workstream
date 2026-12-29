import { isCurrentStatus, isTerminalStatus, type StatusColumn } from '../../server/task-status';
import type { TaskRecord, WorkerRunMeta } from '../../ui/types';
import { extractPrNumber, formatShortDate } from '../../ui/utils/format';
import { labelledColumns } from '../../ui/utils/task-columns';
import {
  UNASSIGNED_AGENT_ID,
  computeAgentCounts,
  computeStatusCounts,
  countActiveFilters,
  filterAndSortTasks,
  getTaskAgentIds,
  listFilterableAgents,
  type TaskSortDirection,
  type TaskSortField,
} from '../../ui/utils/task-filter';
import {
  button, callout, capped, card, column, dim, empty, flexible, icon, isDesktop, link, listRow, picture, pillButton, row, search,
  sectionHead, sectionTitle, segmented, select, spacer, statusGlyph, text, toggle, workerIcon, type Node, type View,
} from './kit';
import { ICONS, PRIORITY_SVG } from './icons';

const MAX_VISIBLE_ENTITIES = 4;
const BOARD_COLUMN_WIDTH = 30;

const PRIORITY_MARKS = { Urgent: ['!!!', 'error'], High: ['!!', 'warning'], Medium: ['!', 'inactive'], Low: ['·', 'inactive'] } as const;

interface Scope {
  columns: StatusColumn[];
  waiting: Set<string>;
  workersByTask: Map<string, WorkerRunMeta[]>;
}

function priorityMark(v: View, { priority }: TaskRecord): Node | null {
  const [mark, color] = priority ? PRIORITY_MARKS[priority] : [];
  return picture(v, PRIORITY_SVG[priority ?? 'none'], priority ?? '', mark ? text(v, mark, { color, size: 'caption' }) : null);
}

/** Stands in for dragging a card: any column the board can write is one pick away. */
function statusPicker(v: View, { columns }: Scope, task: TaskRecord): Node {
  const { sb } = v;
  const current = columns.find((col) => isCurrentStatus(task, col)) ?? columns.find((col) => col.key === task.status);
  const id = (col: StatusColumn) => `${col.key}|${col.optionId ?? ''}`;
  const options = columns.filter((col) => col.writable || col === current);
  const pending = task.githubStatusPending ? dim(v, sb.t('tasks.status.pending')) : null;
  return row(v, [
    select(
      v,
      `status:${task.id}:${sb.tasks.pickerRevision}`,
      current ? id(current) : task.status,
      options.map((col) => ({ value: id(col), label: col.label })),
      (value) => {
        const col = options.find((c) => id(c) === value);
        if (col?.writable) sb.run(sb.updateTaskStatus(task.id, col.key));
      },
      sb.t('tasks.filterSection.status')
    ),
    pending,
  ]);
}

function entities(v: View, scope: Scope, task: TaskRecord): Node[] {
  const { sb } = v;
  const { snapshot } = sb;
  const items: Node[] = [];
  for (const [index, l] of task.links.entries()) {
    if (!('document' in l)) continue;
    const { path, label } = l.document;
    const file = path.startsWith('/') ? path : `${snapshot.state.workstreamDir}/${path}`;
    items.push(button(v, `doc:${task.id}:${index}`, `▤ ${label || path}`, () => sb.openFile(file), { plain: true }));
  }
  if (task.githubIssue) items.push(link(v, task.githubIssue.url, `◎ Issue #${task.githubIssue.number}`));
  for (const l of task.links) {
    if ('pr_url' in l) items.push(link(v, l.pr_url, `⇄ PR ${extractPrNumber(l.pr_url)}`));
  }
  const workers = new Map(snapshot.workers.map((w) => [w.workerId, w]));
  for (const id of getTaskAgentIds(task, scope.workersByTask)) {
    const worker = workers.get(id);
    if (!worker) continue;
    items.push(
      listRow(v, `task-worker:${task.id}:${id}`, worker.title, {
        lead: [workerIcon(v, worker)],
        title: flexible(v, worker.title),
        trail: [dim(v, worker.provider)],
        act: () => sb.openSession(worker),
      })
    );
  }
  for (const sub of snapshot.tasks.filter((s) => s.parentTaskId === task.id)) {
    items.push(
      listRow(v, `sub:${task.id}:${sub.id}`, `${sub.id} ${sub.title}`, {
        lead: [statusGlyph(v, sub.status, scope.waiting.has(sub.id)), dim(v, sub.id, { mono: true })],
        title: flexible(v, sub.title),
        act: () => toggle(sb.tasks.expanded, sub.id),
      })
    );
  }
  return items;
}

function taskDetails(v: View, scope: Scope, task: TaskRecord): Node {
  const { sb } = v;
  const items = entities(v, scope, task);
  const all = sb.tasks.allEntities.has(task.id);
  const hidden = items.length - MAX_VISIBLE_ENTITIES;
  return column(v, [
    statusPicker(v, scope, task),
    ...(all ? items : items.slice(0, MAX_VISIBLE_ENTITIES)),
    hidden > 0 && button(
      v, `entities:${task.id}`, all ? sb.t('tasks.showLess') : sb.t('tasks.showMore', { count: hidden }),
      () => toggle(sb.tasks.allEntities, task.id), { plain: true, dimColor: true }
    ),
  ], { paddingLeft: 3, paddingBottom: 'xs' });
}

function list(v: View, scope: Scope, tasks: TaskRecord[]): Node[] {
  const { sb } = v;
  const { expanded, collapsed, sortField } = sb.tasks;
  const groups = [
    { key: 'waiting', label: sb.t('tasks.group.waiting'), items: tasks.filter((t) => scope.waiting.has(t.id)), glyph: statusGlyph(v, 'in_review', true) },
    ...scope.columns.map((col) => ({
      key: col.key as string,
      label: col.label,
      items: tasks.filter((t) => t.status === col.key && !scope.waiting.has(t.id)),
      glyph: statusGlyph(v, col.key),
    })),
  ];
  return groups.filter((g) => g.items.length > 0).map((group) => {
    const closed = collapsed.has(group.key);
    return column(v, [
      sectionHead(v, `group:${group.key}`, group.label, group.items.length, closed, () => toggle(collapsed, group.key), group.glyph),
      ...(closed ? [] : capped(v, `tasks:${group.key}`, group.items, (task) => {
        const [worker] = scope.workersByTask.get(task.id) ?? [];
        const done = isTerminalStatus(task.status);
        const date = formatShortDate(task[sortField] || task.updatedAt, sb.locale.rawLocale);
        return [
          listRow(v, `task:${task.id}`, `${task.id} ${task.title}`, {
            lead: isDesktop(v)
              ? [priorityMark(v, task), dim(v, task.id, { tabular: true }), statusGlyph(v, task.status, scope.waiting.has(task.id))]
              : [statusGlyph(v, task.status, scope.waiting.has(task.id)), dim(v, task.id, { mono: true }), priorityMark(v, task)],
            title: flexible(v, task.title, { dimColor: done && !isDesktop(v) }),
            trail: [
              worker && workerIcon(v, worker),
              worker && dim(v, worker.provider),
              task.githubStatusPending && dim(v, '↑'),
              dim(v, date, { tabular: true }),
            ],
            act: () => toggle(expanded, task.id),
          }),
          expanded.has(task.id) && taskDetails(v, scope, task),
        ];
      })),
    ]);
  });
}

function board(v: View, scope: Scope, tasks: TaskRecord[]): Node {
  const { sb } = v;
  const byId = new Map(sb.snapshot.tasks.map((t) => [t.id, t]));
  const columns = scope.columns.map((col) => {
    const items = tasks.filter((t) => t.status === col.key);
    return column(v, [
      row(v, [statusGlyph(v, col.key), text(v, col.label, { size: 'footnote', weight: 'semibold' }), dim(v, String(items.length))]),
      ...capped(v, `board:${col.key}`, items, (task) => {
        const parent = task.parentTaskId ? byId.get(task.parentTaskId) : undefined;
        const [worker] = scope.workersByTask.get(task.id) ?? [];
        const pr = task.links.find((l): l is { pr_url: string } => 'pr_url' in l);
        return [card(v, [
          parent && dim(v, `${parent.id} › ${parent.title}`, { wrap: 'truncate-end' }),
          text(v, task.title, { maxLines: 3 }),
          row(v, [
            priorityMark(v, task),
            dim(v, task.id, { mono: true }),
            worker && button(v, `card-worker:${task.id}`, worker.provider, () => sb.openSession(worker), { plain: true }),
            pr && link(v, pr.pr_url, extractPrNumber(pr.pr_url)),
          ]),
          statusPicker(v, scope, task),
        ])];
      }),
    ], { width: BOARD_COLUMN_WIDTH, flexShrink: 0, rowGap: 'xs' });
  });
  // Only the desktop app scrolls sideways. Elsewhere the columns wrap under each other.
  return v.el.Box({
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 1,
    ...(v.surface === 'desktop' ? { overflowX: 'scroll' } : { flexWrap: 'wrap' }),
    children: columns,
  });
}

const ORDERS: Array<[TaskSortField, TaskSortDirection]> = [
  ['updatedAt', 'desc'], ['updatedAt', 'asc'], ['createdAt', 'desc'], ['createdAt', 'asc'],
];

function filters(v: View, scope: Scope): Node {
  const { sb } = v;
  const { tasks: view, snapshot, t } = sb;
  const query = view.query.text;
  const counts = computeStatusCounts(snapshot.tasks, scope.workersByTask, {
    agentIds: view.agentIds, query, keys: scope.columns.map((col) => col.key),
  });
  const agentCounts = computeAgentCounts(snapshot.tasks, scope.workersByTask, { statuses: view.statuses, query });
  const flip = <T>(items: T[], item: T) => (items.includes(item) ? items.filter((i) => i !== item) : [...items, item]);
  const check = (key: string, on: boolean, label: string, count: number, act: () => void) =>
    listRow(v, key, label, {
      lead: [text(v, on ? '☑' : '☐', on ? { color: 'suggestion' } : { dimColor: true })],
      title: flexible(v, label),
      trail: [dim(v, String(count), { tabular: true })],
      act,
    });
  const agents = listFilterableAgents(snapshot.workers, agentCounts.byWorkerId, view.agentIds);
  return card(v, [
    sectionTitle(v, t('tasks.filterSection.status')),
    ...scope.columns.map((col) =>
      check(`filter-status:${col.key}`, view.statuses.includes(col.key), col.label, counts[col.key] ?? 0, () => {
        view.statuses = flip(view.statuses, col.key);
      })
    ),
    sectionTitle(v, t('tasks.filterSection.agent')),
    check('filter-agent:none', view.agentIds.includes(UNASSIGNED_AGENT_ID), t('tasks.filter.unassigned'), agentCounts.unassigned, () => {
      view.agentIds = flip(view.agentIds, UNASSIGNED_AGENT_ID);
    }),
    ...agents.map((w) =>
      check(`filter-agent:${w.workerId}`, view.agentIds.includes(w.workerId), w.title, agentCounts.byWorkerId[w.workerId] ?? 0, () => {
        view.agentIds = flip(view.agentIds, w.workerId);
      })
    ),
    select(
      v, 'order', `${view.sortField}:${view.sortDirection}`,
      ORDERS.map(([field, direction]) => ({
        value: `${field}:${direction}`,
        label: `${t(field === 'createdAt' ? 'tasks.order.created' : 'tasks.order.updated')} · ${t(direction === 'desc' ? 'tasks.order.newest' : 'tasks.order.oldest')}`,
      })),
      (value) => {
        const order = ORDERS.find((o) => o.join(':') === value);
        if (order) [view.sortField, view.sortDirection] = order;
      },
      t('tasks.filter.ordering')
    ),
  ]);
}

export function drawTasks(v: View): Node {
  const { sb } = v;
  const { snapshot, tasks: view, t } = sb;
  const columns = labelledColumns(snapshot, t);
  // A status that left the board would keep filtering everything out with nothing to untick.
  view.statuses = view.statuses.filter((key) => columns.some((col) => col.key === key));
  const workersByTask = new Map<string, WorkerRunMeta[]>();
  for (const w of snapshot.workers) workersByTask.set(w.taskId, [...(workersByTask.get(w.taskId) ?? []), w]);
  const scope: Scope = { columns, waiting: new Set(snapshot.waitingTaskIds), workersByTask };
  const { statuses, agentIds, sortField, sortDirection } = view;
  const found = filterAndSortTasks(snapshot.tasks, workersByTask, { statuses, agentIds, sortField, sortDirection, query: view.query.text });
  const active = countActiveFilters({ statuses, agentIds });
  const clear = () => {
    view.statuses = [];
    view.agentIds = [];
  };

  const field = search(v, 'tasks-search', view.query, t('tasks.searchPlaceholder'));
  const filterLabel = active > 0 ? `${t('tasks.filter')} (${active})` : t('tasks.filter');
  return column(v, [
    !isDesktop(v) && field,
    row(v, [
      pillButton(v, 'filter', filterLabel, () => {
        view.filterOpen = !view.filterOpen;
      }, { on: view.filterOpen || active > 0, lead: icon(v, ICONS.filter, '') }),
      active > 0 && button(v, 'filter-clear', t('tasks.filter.clear'), clear, { plain: true, dimColor: true }),
      isDesktop(v) ? v.el.Box({ flexGrow: 1, flexShrink: 1, minWidth: 0, children: [field] }) : spacer(v),
      snapshot.state.githubProject.syncing && dim(v, `↻ ${t('tasks.syncing')}`),
      segmented(v, (['list', 'board'] as const).map((kind) => ({
        key: `view-${kind}`,
        label: t(kind === 'list' ? 'tasks.list' : 'tasks.board'),
        on: view.view === kind,
        act: () => {
          view.view = kind;
        },
      }))),
    ]),
    view.filterOpen && filters(v, scope),
    view.failed && callout(v, t('tasks.status.failed'), 'error'),
    ...(view.view === 'board' ? [board(v, scope, found)]
      : snapshot.tasks.length === 0 ? [empty(v, t('tasks.empty'))]
      : found.length === 0 ? [empty(v, t('tasks.emptyFiltered'))]
      : list(v, scope, found)),
  ], { rowGap: 'xs' });
}
